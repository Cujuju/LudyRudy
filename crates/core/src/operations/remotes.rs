use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
mod configuration;

const DEFAULT_BITS: u64 = 256;
const MAX_BITS: u64 = 4096;
pub(super) fn secret(bits: &Value) -> Reply {
    let n = if bits.is_null() {
        DEFAULT_BITS
    } else {
        bits.as_u64().unwrap_or_default()
    };
    if !(8..=MAX_BITS).contains(&n) || n % 8 != 0 {
        return Err("Secret size must be a multiple of 8 between 8 and 4096 bits.".into());
    }
    let mut bytes = vec![0_u8; n as usize / 8];
    rand::fill(bytes.as_mut_slice());
    Ok(json!(
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ))
}
pub(super) struct Prompt {
    state: String,
    kind: Value,
    fingerprint: Vec<u8>,
    view: Value,
}
fn fingerprint(config: &Value) -> Vec<u8> {
    Sha256::digest(config.to_string()).to_vec()
}
fn incomplete(reason: &str) -> Value {
    json!({"state":"incomplete","message":format!("{reason} rclone may have saved partial changes. Open the remote’s editor to retry or finish configuration in rclone.")})
}
fn parameters(value: &Value) -> Reply {
    for (key, v) in value.as_object().ok_or("Invalid remote parameters.")? {
        if !providers::option_name(key)
            || key.eq_ignore_ascii_case("type")
            || !(v.is_number()
                || v.is_boolean()
                || v.is_string() && !text(v).contains(['\r', '\n', '\0']))
        {
            return Err("Invalid remote parameter.".into());
        }
    }
    Ok(value.clone())
}
fn crypt(draft: &Value, windows: bool) -> Reply {
    let remote = paths::remote(&draft["targetRemote"], windows)?;
    let path = string(&draft["targetPath"])?;
    if !matches!(
        text(&draft["filenameEncryption"]),
        "off" | "standard" | "obfuscate"
    ) || !draft["directoryNameEncryption"].is_boolean()
    {
        return Err("Invalid crypt remote settings.".into());
    }
    if string(&draft["password"])?.is_empty() && draft["template"].is_null() {
        return Err("Enter a vault password.".into());
    }
    let mut params = json!({"remote":format!("{remote}:{path}"),"filename_encryption":draft["filenameEncryption"],"directory_name_encryption":draft["directoryNameEncryption"]});
    for (from, to) in [("password", "password"), ("salt", "password2")] {
        if !text(&draft[from]).is_empty() {
            params[to] = draft[from].clone();
        }
    }
    Ok(
        json!({"name":draft["name"],"type":"crypt","parameters":params,"template":draft["template"]}),
    )
}

impl Operations {
    async fn features(
        &self,
        remotes: &Value,
        name: &str,
        path: &str,
        source: Option<&str>,
    ) -> Reply {
        let mut current = name;
        let mut directory = path;
        let mut visited = HashSet::new();
        if let Some(source) = source {
            visited.insert(source);
        }
        loop {
            if !visited.insert(current) {
                return Err("Circular crypt remote chain.".into());
            }
            let entry = list(remotes)
                .iter()
                .find(|r| r["name"] == current)
                .ok_or("Unknown crypt target remote.")?;
            if entry["isCrypt"] != true {
                break;
            }
            let Some(next) = entry["targetRemote"].as_str() else {
                break;
            };
            directory = entry["targetPath"]
                .as_str()
                .ok_or("Cannot verify an inline crypt target.")?;
            current = next;
        }
        let probe = directory.trim_matches(['/', '\\']).is_empty();
        let host = if probe { current } else { name };
        let result = self
            .client
            .call("operations/fsinfo", json!({"fs":format!("{host}:")}))
            .await?;
        let buckets = result["Features"]["BucketBased"] == true;
        let root_ok = result["Features"]["BucketBasedRootOK"] == true;
        Ok(
            json!({"bucketBased":buckets,"bucketBasedRootOk":root_ok,"requiresBucket":probe&&buckets&&!root_ok&&text(&result["Root"]).is_empty()}),
        )
    }
    async fn authorize(&self, draft: &Value, editing: bool) -> Reply {
        self.config()?;
        let provider = providers::find(providers::catalog(&self.client).await?, &draft["type"])?;
        if provider["isOAuth"] != true {
            return Err("Unknown OAuth provider.".into());
        }
        let mut config = json!({"provider":provider["name"],"prefix":provider["prefix"],"values":{},
            "daemonIdentity":json!([self.status["sessionId"],self.status["configPath"]]).to_string()});
        let mut source = json!({});
        if editing {
            let remote = paths::remote(&draft["name"], self.windows())?;
            config["remote"] = json!(remote);
            source = self
                .client
                .call("config/get", json!({"name":remote}))
                .await?;
            if source["type"] != draft["type"] {
                return Err("The remote changed. Reopen the editor before authorizing.".into());
            }
        }
        merge(&mut source, &parameters(&draft["parameters"])?)?;
        for option in list(&provider["options"]) {
            let name = string(&option["name"])?;
            if name == "token" || name.starts_with("config_") || source[name].is_null() {
                continue;
            }
            let v = &source[name];
            let s = v
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| v.to_string());
            if !s.is_empty() {
                config["values"][name] = json!(s);
            }
        }
        self.verify().await?;
        Ok(config)
    }
    async fn dependents(&self, name: &str, remotes: &Value) -> Reply<()> {
        let in_scope = |v: &Value| {
            v["configId"].is_null()
                || v["configId"] == self.status["configId"]
                || self.status["configId"].is_null()
        };
        let mut used = vec![];
        for r in list(remotes) {
            if r["targetRemote"] == name {
                used.push(format!("vault {}", text(&r["name"])));
            }
        }
        for p in list(&self.settings["mounts"]) {
            if in_scope(p) && p["remote"] == name {
                used.push(format!("mount profile {}", text(&p["name"])));
            }
        }
        let prefix = format!("{name}:");
        for p in list(&self.settings["jobs"]) {
            if in_scope(p)
                && ["source", "destination"]
                    .iter()
                    .any(|field| text(&p[*field]).starts_with(&prefix))
            {
                used.push(format!("job {}", text(&p["name"])));
            }
        }
        let raw = self.client.call("mount/listmounts", json!({})).await?;
        for m in records(&raw, "mountPoints")? {
            if text(&m["Fs"]).split([':', '{', ',']).next() == Some(name) {
                used.push(format!("mounted drive {}", text(&m["MountPoint"])));
            }
        }
        if !used.is_empty() {
            return Err(format!(
                "Remove what uses {name} first: {}.",
                used.join(", ")
            ));
        }
        Ok(())
    }
    pub(super) async fn remote_command(&mut self, method: &str, args: &Value) -> Reply {
        let input = &args[0];
        if method == "remoteEditor" && input.is_null() {
            return Ok(json!({"providers":providers::catalog(&self.client).await?,"values":{}}));
        }
        self.verify().await?;
        if method == "startAuth" {
            return crate::auth::start(
                &self.client,
                &self.authorize(input, input["name"].is_string()).await?,
            );
        }
        if method == "remoteEditor" {
            let name = paths::remote(&input["name"], self.windows())?;
            let config = self.client.call("config/get", json!({"name":name})).await?;
            if config["type"] != input["type"] {
                return Err("The remote changed. Reopen the editor to reload its settings.".into());
            }
            let provider =
                providers::find(providers::catalog(&self.client).await?, &input["type"])?;
            let mut data = providers::editor(provider, &config, self.windows())?;
            if let Some(prompt) = self.prompts.get(name)
                && prompt.fingerprint == fingerprint(&config)
            {
                data["configuration"] = prompt.view.clone();
            }
            return Ok(data);
        }
        if method == "continueRemoteConfig" {
            return self.resume(input, &args[1]).await;
        }
        let (remotes, _) = inventory::read(&self.client, self.windows()).await?;
        let draft = if method == "createCryptRemote" {
            crypt(input, self.windows())?
        } else {
            input.clone()
        };
        let name = paths::remote(
            if draft.is_object() {
                &draft["name"]
            } else {
                &draft
            },
            self.windows(),
        )?;
        let existing = list(&remotes).iter().find(|r| r["name"] == name);
        let creating = matches!(method, "createRemote" | "createCryptRemote");
        if creating && existing.is_some() {
            return Err("A remote with that name already exists.".into());
        }
        if !creating && existing.is_none() {
            return Err("Unknown rclone remote.".into());
        }
        if method == "remoteFeatures" {
            return self.features(&remotes, name, "", None).await;
        }
        if method == "testRemote" {
            return self
                .client
                .call(
                    "operations/stat",
                    json!({"fs":format!("{name}:"),"remote":""}),
                )
                .await
                .map(|_| Value::Null);
        }
        if existing.is_some_and(|r| r["source"] == "environment") {
            return Err("This remote is defined by environment variables. Change it where rclone is started.".into());
        }
        if method == "deleteRemote" {
            self.dependents(name, &remotes).await?;
            self.verify().await?;
            self.refreshed = None;
            self.client
                .call("config/delete", json!({"name":name}))
                .await?;
            self.prompts.remove(name);
            return Ok(Value::Null);
        }
        if existing.is_some_and(|r| r["type"] != draft["type"]) {
            return Err("The remote provider cannot be changed.".into());
        }
        self.write_remote(name, &draft, &remotes, creating).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_options() {
        for raw in [
            json!({"type":"other"}),
            json!({"pass":"bad\nvalue"}),
            json!({"_name":"bad"}),
            json!({"a":[]}),
        ] {
            assert!(parameters(&raw).is_err());
        }
        assert_eq!(text(&secret(&json!(256)).unwrap()).len(), 64);
        assert!(secret(&json!(7)).is_err());
    }
}
