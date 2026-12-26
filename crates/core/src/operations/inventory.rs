use super::*;
use paths::describe;
use sha2::{Digest, Sha256};

fn environment(raw: &Value) -> Value {
    if raw["error"] != false {
        return json!({});
    }
    let lines = text(&raw["result"])
        .lines()
        .map(str::trim)
        .filter(|s| s.starts_with(['[', '{', ']']))
        .collect::<String>();
    let parsed: Value = serde_json::from_str(&lines).unwrap_or_default();
    let mut result = json!({});
    for v in list(&parsed) {
        if let (Some(name), Some(kind)) = (v["name"].as_str(), v["type"].as_str()) {
            result[name.to_lowercase()] = json!({"type":kind});
        }
    }
    result
}
fn summary(name: &str, raw: &Value, environment: bool, windows: bool) -> Value {
    let mut config = json!({});
    for key in [
        "type",
        "provider",
        "region",
        "filename_encryption",
        "directory_name_encryption",
    ] {
        if let Some(s) = raw[key].as_str() {
            config[key] = json!(s);
        }
    }
    let kind = raw["type"].as_str().unwrap_or("unknown");
    let crypt = kind == "crypt";
    let (display, target, path) = describe(if crypt { text(&raw["remote"]) } else { "" }, windows);
    if !display.is_empty() {
        config["remote"] = json!(display);
    }
    let shared = kind == "drive"
        && !environment
        && [
            "client_id",
            "service_account_file",
            "service_account_credentials",
        ]
        .iter()
        .all(|k| text(&raw[*k]).is_empty())
        && !matches!(
            text(&raw["env_auth"]).to_lowercase().as_str(),
            "1" | "true" | "t"
        );
    let encrypted = crypt && !environment;
    json!({"name":name,"source":if environment{"environment"}else{"file"},"type":kind,
        "isCrypt":crypt,"usesSharedClient":shared,"targetRemote":target,"targetPath":path,
        "filenameEncryption":encrypted.then(||raw["filename_encryption"].as_str().unwrap_or("standard")),
        "directoryNameEncryption":encrypted.then(||!matches!(text(&raw["directory_name_encryption"]).to_lowercase().as_str(),"0"|"f"|"false")),
        "config":config})
}
fn fingerprint(mut files: Value, summaries: &[Value]) -> Vec<u8> {
    if let Some(files) = files.as_object_mut() {
        for file in files.values_mut() {
            if let Ok(Value::Object(mut token)) = serde_json::from_str(text(&file["token"])) {
                for field in ["access_token", "expiry", "expires_in"] {
                    token.remove(field);
                }
                file["token"] = Value::Object(token);
            }
        }
    }
    let mut names = summaries.iter().map(Value::to_string).collect::<Vec<_>>();
    names.sort();
    Sha256::digest(json!([files, names]).to_string().as_bytes()).to_vec()
}
pub(super) async fn read(client: &Client, windows: bool) -> Reply<(Value, Vec<u8>)> {
    let (names, dump, env) = tokio::join!(
        client.call("config/listremotes", json!({})),
        client.call("config/dump", json!({})),
        client.call(
            "core/command",
            json!({"command":"listremotes","arg":["--json","--config="]})
        )
    );
    let files = dump?;
    if !files.is_object() {
        return Err("Invalid rclone configuration.".into());
    }
    let env = environment(&env.unwrap_or_default());
    let mut rows = vec![];
    for name in records(&names?, "remotes")? {
        let name = string(name)?;
        let external = env.get(name.to_lowercase());
        let raw = external.unwrap_or(&files[name]);
        rows.push(summary(
            name,
            raw,
            external.is_some() || files[name].is_null(),
            windows,
        ));
    }
    let hash = fingerprint(files, &rows);
    Ok((Value::Array(rows), hash))
}
impl Operations {
    pub(super) async fn inventory(&mut self) {
        let (remotes, mounts, limit) = tokio::join!(
            read(&self.client, self.windows()),
            self.observe_mounts(),
            transfers::limit(&self.client, &Value::Null)
        );
        if let Err(error) = self.verify().await {
            self.stale = json!({"remotes":error,"mounts":error,"bandwidth":error});
            self.refreshed = None;
            return;
        }
        if let Some(limit) = self.observe("bandwidth", limit) {
            self.bandwidth = limit;
        }
        if let Some(mounts) = self.observe("mounts", mounts) {
            self.mounts = mounts;
        }
        let summaries = remotes.map(|(rows, hash)| {
            if self.fingerprint != hash {
                self.fingerprint = hash;
                self.revision += 1;
            }
            rows
        });
        if let Some(rows) = self.observe("remotes", summaries) {
            self.remotes = rows;
        }
        self.refreshed = Some(Instant::now());
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filter_credentials() {
        let v = summary(
            "vault",
            &json!({"type":"crypt","password":"private","remote":"drive,token=private:path"}),
            false,
            false,
        );
        assert!(!v.to_string().contains("private"));
        assert_eq!(v["targetRemote"], "drive");
    }
    #[test]
    fn stable_on_refresh() {
        let digest = |access: &str, refresh: &str| {
            fingerprint(
                json!({"remote":{"token":json!({"access_token":access,"refresh_token":refresh}).to_string()}}),
                &[],
            )
        };
        assert_eq!(digest("1", "a"), digest("2", "a"));
        assert_ne!(digest("1", "a"), digest("1", "b"));
    }
}
