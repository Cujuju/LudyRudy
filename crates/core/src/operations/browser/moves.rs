use super::*;
use std::collections::HashSet;

fn guard(from: &str, to: &str, insensitive: bool, tree: bool) -> Reply<()> {
    let a = key(from, insensitive);
    let b = key(to, insensitive);
    if a == b {
        return Err(
            "The destination is an equivalent spelling of the source path on this remote.".into(),
        );
    }
    if tree && (a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))) {
        return Err("Choose a destination outside the source tree.".into());
    }
    Ok(())
}
fn missing(error: &str) -> bool {
    error.contains("was not found") || error.contains("HTTP 404") || error == "Directory not found."
}
async fn recursive(
    client: &Client,
    fs: &str,
    root: &str,
    insensitive: bool,
) -> Reply<HashSet<String>> {
    let mut names = HashSet::new();
    let entries = listing(
        client,
        &json!({"fs":fs,"remote":root}),
        json!({"recurse":true}),
    )
    .await?;
    for item in entries {
        let path = string(&item["Path"])?;
        let rel = path.strip_prefix(&format!("{root}/")).unwrap_or(path);
        let mut name = key(rel, insensitive);
        if item["IsDir"] == true {
            name.push('/');
        }
        names.insert(name);
    }
    Ok(names)
}
impl Operations {
    pub(super) async fn move_entry(
        &self,
        entry: &Value,
        parent: &Value,
        folder: bool,
        config: &Value,
        dest: &str,
    ) -> Reply {
        let remote = string(&entry["parent"]["remote"])?;
        let fs = format!("{remote}:");
        let file = string(&entry["name"])?;
        let from = join(
            &relative(string(&entry["parent"]["path"])?, true, self.windows())?,
            file,
        );
        let to = relative(dest, false, self.windows())?;
        if from == to {
            return Ok(Value::Null);
        }
        let insensitive = self
            .client
            .call("operations/fsinfo", json!({"fs":fs}))
            .await?["Features"]["CaseInsensitive"]
            == true;
        guard(&from, &to, insensitive, folder)?;
        let (dir, leaf) = to.rsplit_once('/').unwrap_or(("", &to));
        let drive = config["type"] == "drive";
        let dst_parent = directory(
            &self.client,
            &json!({"remote":remote,"path":dir}),
            self.windows(),
            config,
        )
        .await?;
        let target = child(&dst_parent, leaf);
        if !self.client.call("operations/stat", target.clone()).await?["item"].is_null() {
            return Err(CONFLICT.into());
        }
        if !drive || folder {
            match listing(&self.client, &target, Value::Null).await {
                Ok(v) if !v.is_empty() || drive => return Err(CONFLICT.into()),
                Err(e) if !missing(&e) => return Err(e),
                _ => {}
            }
        }
        if !folder {
            self.verify_entry(entry, parent, false, drive).await?;
            let src = child(parent, file);
            let mut opts = no_clobber();
            if src["fs"] != target["fs"] {
                opts["ServerSideAcrossConfigs"] = json!(true);
            }
            self.client.call("operations/movefile",json!({"srcFs":src["fs"],"srcRemote":src["remote"],"dstFs":target["fs"],"dstRemote":target["remote"],"_config":opts})).await?;
            let rows=listing(&self.client,&dst_parent,Value::Null).await.map_err(|_|"Could not confirm whether the move completed. Check both paths before retrying.")?;
            if rows.iter().any(|v| v["IsDir"] == true && v["Name"] == leaf) {
                return Err(
                    "Both a file and a folder now exist at the destination. Check both paths."
                        .into(),
                );
            }
            return Ok(Value::Null);
        }
        if drive {
            let path_parent = directory(
                &self.client,
                &json!({"remote":remote,"path":entry["parent"]["path"]}),
                self.windows(),
                config,
            )
            .await?;
            self.verify_entry(entry, &path_parent, true, true).await?;
        }
        let before = recursive(&self.client, &fs, &from, insensitive).await?;
        self.verify_entry(entry, parent, true, drive).await?;
        let result=self.client.call("sync/move",json!({"srcFs":format!("{fs}{from}"),"dstFs":format!("{fs}{to}"),"createEmptySrcDirs":true,"deleteEmptySrcDirs":true,"_config":no_clobber()})).await;
        let after = recursive(&self.client, &fs, &to, insensitive).await;
        if let Err(e) = result {
            let mut progress = "Some files may have moved.".to_owned();
            if let (Ok(dst), Ok(src)) = (
                after,
                recursive(&self.client, &fs, &from, insensitive).await,
            ) {
                let files = before
                    .iter()
                    .filter(|name| !name.ends_with('/'))
                    .collect::<Vec<_>>();
                let moved = files
                    .iter()
                    .filter(|s| !src.contains(**s) && dst.contains(**s))
                    .count();
                if files
                    .iter()
                    .all(|name| src.contains(*name) || dst.contains(*name))
                {
                    progress = format!("Moved {moved} of {} files.", files.len());
                }
            }
            return Err(format!(
                "{e} {progress} Check both folders before retrying."
            ));
        }
        let unknown = "Could not confirm whether the folder move completed. Check both folders before retrying.";
        if !after.map_err(|_| unknown)?.is_subset(&before)
            || !self
                .client
                .call("operations/stat", json!({"fs":fs,"remote":from}))
                .await
                .map_err(|_| unknown)?["item"]
                .is_null()
        {
            return Err(unknown.into());
        }
        Ok(Value::Null)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_overlap() {
        assert!(guard("dir", "DIR", true, false).is_err());
        assert!(guard("dir", "dir/a", false, true).is_err());
        assert!(guard("dir/a", "DIR", true, true).is_err());
        assert!(guard("dir", "dir2/a", true, true).is_ok());
    }
}
