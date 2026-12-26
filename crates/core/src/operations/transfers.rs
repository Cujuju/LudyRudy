use super::*;
use paths::{absolute, describe, join, relative};

pub(super) async fn limit(client: &Client, rate: &Value) -> Reply {
    let mut params = json!({});
    if !rate.is_null() {
        if string(rate)?.trim().is_empty() {
            return Err("Enter an rclone bandwidth rate.".into());
        }
        params["rate"] = rate.clone();
    }
    let reply = client.call("core/bwlimit", params).await?;
    Ok(
        json!({"bwLimit":string(&reply["rate"])?,"bwLimitTx":reply["bytesPerSecondTx"],"bwLimitRx":reply["bytesPerSecondRx"]}),
    )
}
pub(super) async fn stats(client: &Client, windows: bool) -> Reply {
    let raw = client.call("core/stats", json!({})).await?;
    let mut output = json!({"eta":raw["eta"]});
    for key in [
        "bytes",
        "totalBytes",
        "speed",
        "transfers",
        "totalTransfers",
        "checks",
        "errors",
    ] {
        if !raw[key].is_number() {
            return Err("Invalid transfer statistics.".into());
        }
        output[key] = raw[key].clone();
    }
    let mut active = vec![];
    for item in list(&raw["transferring"]) {
        let mut row = json!({"name":string(&item["name"])?,"size":item["size"],"eta":item["eta"]});
        for key in ["bytes", "speed"] {
            row[key] = item.get(key).cloned().unwrap_or(json!(0));
        }
        for key in ["srcFs", "dstFs"] {
            row[key] = json!(item[key].as_str().map(|s| describe(s, windows).0));
        }
        active.push(row);
    }
    output["transferring"] = Value::Array(active);
    Ok(output)
}
fn location(fs: &Value, file: &str, windows: bool, mounts: &Value) -> Value {
    if text(fs).is_empty() {
        return Value::Null;
    }
    let (display, remote, path) = describe(text(fs), windows);
    let mut target = Value::Null;
    let mut mount = Value::Null;
    if let Some(path) = path {
        if let Some(remote) = remote {
            if paths::valid(remote, windows)
                && let (Ok(root), Ok(name)) =
                    (relative(path, true, windows), relative(file, true, windows))
            {
                target = json!({"remote":remote,"path":join(&root,&name)});
            }
        } else if let Ok(full) = absolute(&join(path, file), windows, false) {
            let normalize = |p: &str| {
                if windows {
                    p.to_lowercase()
                        .replace("\\\\?\\unc\\", "\\\\")
                        .replace("\\\\?\\", "")
                } else {
                    p.to_string()
                }
            };
            let full = normalize(&full);
            let sep = if windows { '\\' } else { '/' };
            let mut depth = 0;
            for m in list(mounts) {
                if m["status"] != "mounted" {
                    continue;
                }
                if let Ok(point) = absolute(text(&m["mountPoint"]), windows, true) {
                    let key = normalize(&point);
                    if key.len() > depth
                        && (key == full
                            || full.starts_with(&format!("{}{sep}", key.trim_end_matches(sep))))
                    {
                        mount = m["mountPoint"].clone();
                        depth = key.len();
                    }
                }
            }
        }
    }
    json!({"display":display,"currentMount":mount,"target":target})
}
pub(super) async fn history(client: &Client, windows: bool, mounts: &Value) -> Reply {
    let result = client.call("core/transferred", json!({})).await?;
    let mut rows = vec![];
    for transfer in records(&result, "transferred")? {
        let name = string(&transfer["name"])?;
        rows.push(json!({"source":location(&transfer["srcFs"],name,windows,mounts),
            "destination":location(&transfer["dstFs"],"",windows,mounts),
            "name":name,"size":transfer["size"],"bytes":transfer["bytes"],"checked":transfer["checked"],
            "startedAt":transfer["started_at"],"completedAt":transfer["completed_at"],"failed":!text(&transfer["error"]).is_empty()}));
    }
    Ok(Value::Array(rows))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes() {
        let mounts = json!([{"mountPoint":"D:\\","status":"mounted"},{"mountPoint":"D:\\deep","status":"mounted"}]);
        assert_eq!(
            location(&json!("d:/deep"), "file", true, &mounts)["currentMount"],
            "D:\\deep"
        );
        assert_eq!(
            location(&json!("vault:dir"), "file", true, &mounts)["target"],
            json!({"remote":"vault","path":"dir/file"})
        );
        assert!(location(&json!("vault:dir"), "../file", true, &mounts)["target"].is_null());
    }
}
