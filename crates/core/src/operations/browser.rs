use super::*;
use paths::{join, relative};
mod moves;
mod native;

const CHANGED: &str = "The selected entry changed on the remote. Refresh and try again.";
const CONFLICT: &str = "The destination already exists.";

fn child(dir: &Value, leaf: &str) -> Value {
    json!({"fs":dir["fs"],"remote":join(text(&dir["remote"]),leaf)})
}
fn name(value: &Value, windows: bool) -> Reply<&str> {
    let name = string(value)?;
    if relative(name, false, windows)? != name || name.contains('/') {
        return Err("Invalid entry name.".into());
    }
    Ok(name)
}
fn unique<'a>(entries: &'a [Value], name: &str, folder: bool) -> Reply<Option<&'a Value>> {
    let mut matches = entries
        .iter()
        .filter(|e| e["Name"] == name && e["IsDir"] == folder);
    let result = matches.next();
    if matches.next().is_some() {
        return Err(
            "More than one entry has this name. Rename one in the provider and try again.".into(),
        );
    }
    if !folder
        && entries.iter().any(|e| {
            e["IsDir"] == false
                && text(&e["MimeType"]).starts_with("application/vnd.google-apps.")
                && name.starts_with(&format!("{}.", text(&e["Name"])))
        })
    {
        return Err("This name can resolve to a Google Docs export alias.".into());
    }
    Ok(result)
}

async fn listing(client: &Client, dir: &Value, options: Value) -> Reply<Vec<Value>> {
    let mut request = dir.clone();
    request["_config"] = json!({"UseServerModTime":true});
    if !options.is_null() {
        request["opt"] = options;
    }
    let mut result = client.call("operations/list", request).await?;
    match result["list"].take() {
        Value::Null => Ok(vec![]),
        Value::Array(items) => Ok(items),
        _ => Err("Invalid listing.".into()),
    }
}
async fn directory(client: &Client, dir: &Value, windows: bool, config: &Value) -> Reply {
    let remote = paths::remote(&dir["remote"], windows)?;
    let path = relative(string(&dir["path"])?, true, windows)?;
    let fs = format!("{remote}:");
    let plain = json!({"fs":fs,"remote":path});
    if config["type"] != "drive" || path.is_empty() {
        return Ok(plain);
    }
    let mut target = json!({"fs":fs,"remote":""});
    let mut parts = path.split('/').peekable();
    let pin = dir["id"].is_string()
        && config["root_folder_id"] != "appDataFolder"
        && text(&config["resource_key"]).is_empty()
        && client.call("operations/fsinfo", json!({"fs":fs})).await?["Name"] == remote;
    while let Some(part) = parts.next() {
        let rows = listing(client, &target, Value::Null).await?;
        let last = parts.peek().is_none();
        let selected = if last && pin {
            rows.iter().find(|item| {
                item["IsDir"] == true && item["Name"] == part && item["ID"] == dir["id"]
            })
        } else {
            unique(&rows, part, true)?
        };
        let Some(entry) = selected else {
            if dir["id"].is_string() {
                return Err(CHANGED.into());
            }
            return Ok(plain);
        };
        if last && dir["id"].is_string() && entry["ID"] != dir["id"] {
            return Err(CHANGED.into());
        }
        target = if last && pin {
            json!({"fs":{"_name":remote,"root_folder_id":entry["ID"],"shared_with_me":"false","starred_only":"false"},"remote":""})
        } else {
            child(&target, part)
        };
    }
    Ok(target)
}
pub async fn browse(client: &Client, dir: &Value) -> Reply {
    let (version, before) = tokio::try_join!(
        client.call("core/version", json!({})),
        client.call("job/list", json!({}))
    )?;
    let windows = version["os"] == "windows" || version["os"].is_null();
    let remote = paths::remote(&dir["remote"], windows)?;
    let config = client
        .call("config/get", json!({"name":remote}))
        .await
        .unwrap_or_default();
    let target = directory(client, dir, windows, &config).await?;
    let options = if config["type"] == "crypt" {
        json!({"showEncrypted":true})
    } else {
        Value::Null
    };
    let entries = listing(client, &target, options).await?;
    if client.call("job/list", json!({})).await?["executeId"] != before["executeId"] {
        return Err(CHANGED.into());
    }
    let mut rows = Vec::with_capacity(entries.len());
    for item in entries {
        let path = if target["fs"].is_object() {
            join(text(&dir["path"]), text(&item["Path"]))
        } else {
            text(&item["Path"]).to_owned()
        };
        let mut row = json!({"name":item["Name"],"path":path,"isDir":item["IsDir"],"size":item["Size"],"modTime":text(&item["ModTime"]),"mimeType":text(&item["MimeType"])});
        for (key, field) in [("ID", "id"), ("Tier", "tier"), ("Encrypted", "encrypted")] {
            if !text(&item[key]).is_empty() {
                row[field] = item[key].clone();
            }
        }
        rows.push(row);
    }
    Ok(Value::Array(rows))
}

fn no_clobber() -> Value {
    json!({"Immutable":true,"IgnoreTimes":true,"IgnoreExisting":false,"UpdateOlder":false,"SizeOnly":false,"Checksum":false,"CompareDest":[],"CopyDest":[],"NameTransform":[]})
}
fn key(name: &str, insensitive: bool) -> String {
    if insensitive {
        name.to_lowercase()
    } else {
        name.to_owned()
    }
}
impl Operations {
    async fn verify_entry(
        &self,
        entry: &Value,
        parent: &Value,
        folder: bool,
        drive: bool,
    ) -> Reply<()> {
        let leaf = name(&entry["name"], self.windows())?;
        let rows = listing(&self.client, parent, Value::Null).await?;
        let current = unique(&rows, leaf, folder)?.ok_or(CHANGED)?;
        if (entry["id"].is_string() || drive)
            && (entry["id"].is_null() || entry["id"] != current["ID"])
        {
            return Err(CHANGED.into());
        }
        self.verify().await
    }
    pub(super) async fn files(&self, method: &str, args: &Value) -> Reply {
        if matches!(method, "uploadFiles" | "downloadFile") && !self.managed() {
            return Err("Native file transfers require the managed daemon.".into());
        }
        self.verify().await?;
        let input = &args[0];
        let dir = if matches!(method, "mkdir" | "uploadFiles") {
            input
        } else {
            &input["parent"]
        };
        let remote = paths::remote(&dir["remote"], self.windows())?;
        let config = self
            .client
            .call("config/get", json!({"name":remote}))
            .await?;
        if config["type"] == "drive" {
            self.client.call("fscache/clear", json!({})).await?;
        }
        let parent = directory(&self.client, dir, self.windows(), &config).await?;
        if method == "mkdir" {
            let path = relative(string(&args[1])?, false, self.windows())?;
            let mut to = json!({"remote":remote,"path":path});
            let root = text(&dir["path"]);
            if let Some(tail) = path.strip_prefix(&format!("{root}/")) {
                self.verify().await?;
                return self
                    .client
                    .call("operations/mkdir", child(&parent, tail))
                    .await;
            }
            to = directory(&self.client, &to, self.windows(), &config).await?;
            self.verify().await?;
            return self.client.call("operations/mkdir", to).await;
        }
        if method == "uploadFiles" {
            return self.upload(&parent, &args[1], &args[2]).await;
        }
        let leaf = name(&input["name"], self.windows())?;
        let target = child(&parent, leaf);
        let folder = matches!(method, "purge" | "moveDirectory");
        if matches!(method, "moveFile" | "moveDirectory") {
            return self
                .move_entry(input, &parent, folder, &config, string(&args[1])?)
                .await;
        }
        self.verify_entry(input, &parent, folder, config["type"] == "drive")
            .await?;
        if method == "downloadFile" {
            return self.download(&target, &args[1]).await;
        }
        self.client
            .call(
                if folder {
                    "operations/purge"
                } else {
                    "operations/deletefile"
                },
                target,
            )
            .await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_and_alias_guard() {
        assert!(
            unique(
                &[
                    json!({"Name":"x","IsDir":false}),
                    json!({"Name":"x","IsDir":false})
                ],
                "x",
                false
            )
            .is_err()
        );
        assert!(unique(&[json!({"Name":"x","IsDir":false,"MimeType":"application/vnd.google-apps.document"})],"x.docx",false).is_err());
    }
}
