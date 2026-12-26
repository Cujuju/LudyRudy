use super::*;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
fn local(value: &Value) -> Reply<(&str, &str)> {
    let path = Path::new(string(value)?);
    if !path.is_absolute() {
        return Err("Select an absolute local path.".into());
    }
    let directory = path
        .parent()
        .and_then(Path::to_str)
        .ok_or("Invalid local directory.")?;
    let filename = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid local filename.")?;
    Ok((directory, filename))
}
fn available(name: &str, occupied: &mut HashSet<String>, insensitive: bool) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(name);
    let ext = &name[stem.len()..];
    let mut suffix = 1;
    loop {
        let candidate = format!("{stem} ({suffix}){ext}");
        if occupied.insert(key(&candidate, insensitive)) {
            return candidate;
        }
        suffix += 1;
    }
}
impl Operations {
    pub(super) async fn download(&self, src: &Value, to: &Value) -> Reply {
        let (folder, name) = local(to)?;
        self.client.call("operations/copyfile",json!({"srcFs":src["fs"],"srcRemote":src["remote"],"dstFs":folder,"dstRemote":name})).await?;
        Ok(json!(true))
    }
    pub(super) async fn upload(&self, dir: &Value, files: &Value, action: &Value) -> Reply {
        let mut uploaded = vec![];
        let features = self
            .client
            .call("operations/fsinfo", json!({"fs":dir["fs"]}))
            .await?;
        let insensitive = features["Features"]["CaseInsensitive"] == true;
        let mut existing: HashMap<String, Vec<Value>> = HashMap::new();
        for e in listing(&self.client, dir, Value::Null).await? {
            existing
                .entry(key(string(&e["Name"])?, insensitive))
                .or_default()
                .push(e);
        }
        let mut selected = HashSet::new();
        let mut plan = vec![];
        let mut conflicts = vec![];
        let mut can_replace = true;
        for path in array(files)? {
            let (folder, name) = local(path)?;
            let k = key(name, insensitive);
            let repeat = !selected.insert(k.clone());
            let matches = existing.get(&k);
            let conflict = repeat || matches.is_some();
            let replacement = matches
                .filter(|v| !repeat && v.len() == 1 && v[0]["IsDir"] == false)
                .map(|v| text(&v[0]["Name"]));
            if conflict {
                conflicts.push(name);
                can_replace &= replacement.is_some();
            }
            plan.push((folder, name, conflict, replacement));
        }
        let replace = action == "replace";
        if !conflicts.is_empty() && action != "keepBoth" && (!replace || !can_replace) {
            return Ok(json!({"uploaded":uploaded,"conflicts":conflicts,"canReplace":can_replace}));
        }
        selected.extend(existing.keys().cloned());
        for (i, &(folder, name, conflict, replacement)) in plan.iter().enumerate() {
            let mut opts = no_clobber();
            let target = if replace && let Some(old) = replacement {
                opts["Immutable"] = json!(false);
                old.to_owned()
            } else if conflict {
                available(name, &mut selected, insensitive)
            } else {
                name.to_owned()
            };
            let params = json!({"srcFs":folder,"srcRemote":name,"dstFs":dir["fs"],"dstRemote":join(text(&dir["remote"]),&target),"_config":opts});
            let result = match self.verify().await {
                Ok(()) => self.client.call("operations/copyfile", params).await,
                Err(e) => Err(e),
            };
            if let Err(error) = result {
                return Ok(
                    json!({"uploaded":uploaded,"skipped":plan[i+1..].iter().map(|p|p.1).collect::<Vec<_>>(),"failure":{"file":name,"message":error}}),
                );
            }
            uploaded.push(target);
        }
        Ok(json!({"uploaded":uploaded}))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reserve_all_names() {
        let mut occupied = HashSet::from(["a (1).txt".into(), "a.txt".into()]);
        assert_eq!(available("A.txt", &mut occupied, true), "A (2).txt");
        assert_eq!(available("a.txt", &mut occupied, true), "a (3).txt");
    }
}
