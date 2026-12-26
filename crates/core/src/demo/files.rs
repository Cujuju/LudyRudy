use super::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Clone, PartialEq)]
pub(super) struct Target {
    pub remote: String,
    pub path: String,
    root: String,
}
impl Target {
    pub fn sub(&self, suffix: &str) -> Self {
        Self {
            path: format!("{}/{}", self.path, suffix)
                .trim_matches('/')
                .to_string(),
            ..self.clone()
        }
    }
    pub fn fs(&self) -> String {
        format!("{}:{}", self.remote, self.path)
    }
}
fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or_default()
}
fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |pair| pair.0)
}
fn relative<'a>(root: &str, path: &'a str) -> Option<&'a str> {
    if root.is_empty() {
        Some(path)
    } else {
        path.strip_prefix(root)?.strip_prefix('/')
    }
}
fn folder(path: &str) -> Value {
    json!({"Path":path,"Name":leaf(path),"Size":-1,"IsDir":true,"MimeType":"inode/directory","ID":Uuid::new_v4().to_string(),"ModTime":STAMP})
}
fn encrypted(target: &Target, dir: bool, config: &Value) -> String {
    if target.remote == "gdrive-vault" && target.path == "journal.txt" && !dir {
        return "encrypted-journal".to_owned();
    }
    let parts = target.path.split('/').collect::<Vec<_>>();
    parts
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let directory = dir || i + 1 < parts.len();
            if config["filename_encryption"] == "off" {
                if directory {
                    name.to_string()
                } else {
                    format!("{name}.bin")
                }
            } else if directory && config["directory_name_encryption"] == "false" {
                name.to_string()
            } else {
                format!("encrypted-{:x}", Sha256::digest(name.as_bytes()))
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}
pub(super) struct Files(HashMap<String, Vec<Value>>);
impl Files {
    pub fn new(data: &Value) -> Self {
        let mut result = Self(HashMap::new());
        for (name, dirs) in data["listings"].as_object().unwrap() {
            let entries = dirs
                .as_object()
                .unwrap()
                .values()
                .flat_map(|rows| rows.as_array().unwrap().iter().cloned())
                .collect();
            result.0.insert(name.clone(), entries);
        }
        let vault = result.target(&json!("gdrive-vault:")).unwrap();
        for entry in result.0[&vault.remote].clone() {
            result
                .write(&vault.sub(text(&entry["Path"])), &entry, data)
                .unwrap();
        }
        result
    }
    pub fn create(&mut self, name: &str) {
        self.0.insert(name.to_owned(), vec![]);
    }
    pub fn delete(&mut self, name: &str) {
        self.0.remove(name);
    }
    pub fn target(&self, fs: &Value) -> Result<Target, String> {
        let (name, root) = if fs.is_object() {
            let name = text(&fs["_name"]);
            let item = self
                .0
                .get(name)
                .and_then(|items| {
                    items
                        .iter()
                        .find(|e| e["IsDir"] == true && e["ID"] == fs["root_folder_id"])
                })
                .ok_or("Directory not found.")?;
            (name, text(&item["Path"]))
        } else {
            text(fs)
                .split_once(':')
                .ok_or("Only demo remotes are available.")?
        };
        if !self.0.contains_key(name) {
            return Err("Unknown demo remote.".into());
        }
        let root = root.trim_matches('/').to_owned();
        Ok(Target {
            remote: name.to_owned(),
            path: root.clone(),
            root,
        })
    }
    pub fn item(&self, target: &Target) -> Option<Value> {
        if target.path.is_empty() {
            return Some(folder(""));
        }
        self.0[&target.remote]
            .iter()
            .find(|e| e["Path"] == target.path)
            .cloned()
    }
    pub fn children(&self, target: &Target, recurse: bool) -> Vec<Value> {
        self.0[&target.remote]
            .iter()
            .filter(|e| {
                let path = text(&e["Path"]);
                if recurse {
                    relative(&target.path, path).is_some()
                } else {
                    parent(path) == target.path
                }
            })
            .cloned()
            .collect()
    }
    fn targets(&self, source: &Target, dir: bool, data: &Value) -> Result<Vec<Target>, String> {
        let mut seen = HashSet::new();
        let mut targets = vec![source.clone()];
        while let Some(target) = targets.last() {
            if !seen.insert(target.remote.clone()) {
                return Err("Circular crypt remote chain.".into());
            }
            let config = &data["remotes"][&target.remote];
            if config["type"] != "crypt" {
                break;
            }
            let backing = self.target(&config["remote"])?;
            targets.push(backing.sub(&encrypted(target, dir, config)));
        }
        Ok(targets)
    }
    pub fn write(&mut self, target: &Target, entry: &Value, data: &Value) -> Result<(), String> {
        for t in self.targets(target, entry["IsDir"] == true, data)? {
            if t.path.is_empty() {
                continue;
            }
            let entries = self.0.get_mut(&t.remote).ok_or("Unknown demo remote.")?;
            let mut path = parent(&t.path);
            while !path.is_empty() {
                if let Some(e) = entries.iter().find(|e| e["Path"] == path) {
                    if e["IsDir"] != true {
                        return Err("Not a directory.".into());
                    }
                } else {
                    entries.push(folder(path));
                }
                path = parent(path);
            }
            let mut next = entry.clone();
            next["Path"] = json!(t.path);
            next["Name"] = json!(leaf(&t.path));
            if let Some(e) = entries.iter_mut().find(|e| e["Path"] == t.path) {
                *e = next;
            } else {
                entries.push(next);
            }
        }
        Ok(())
    }
    pub fn remove(&mut self, target: &Target, folder: bool, data: &Value) -> Result<(), String> {
        let mut ids = HashSet::new();
        for t in self.targets(target, folder, data)? {
            if t.path.is_empty() {
                return Err("Cannot delete a demo remote root.".into());
            }
            let entries = self.0.get_mut(&t.remote).ok_or("Unknown demo remote.")?;
            entries.retain(|e| {
                let remove =
                    e["Path"] == t.path || folder && relative(&t.path, text(&e["Path"])).is_some();
                if remove {
                    ids.insert(text(&e["ID"]).to_owned());
                }
                !remove
            });
        }
        for items in self.0.values_mut() {
            items.retain(|e| !ids.contains(text(&e["ID"])));
        }
        Ok(())
    }
    pub fn mkdir(&mut self, t: &Target, data: &Value) -> Result<(), String> {
        if let Some(item) = self.item(t) {
            if item["IsDir"] == true {
                return Ok(());
            }
            return Err("A file already uses that name.".into());
        }
        self.write(t, &folder(&t.path), data)
    }
    pub fn request(&mut self, method: &str, p: &Value, data: &Value) -> Result<Value, String> {
        let root = self.target(&p["fs"])?;
        let t = root.sub(text(&p["remote"]));
        let config = &data["remotes"][&t.remote];
        let kind = text(&config["type"]);
        let item = self.item(&t);
        Ok(match method {
            "operations/stat" => json!({"item":item}),
            "operations/mkdir" => {
                self.mkdir(&t, data)?;
                json!({})
            }
            "operations/deletefile" | "operations/purge" => {
                let dir = method == "operations/purge";
                if item.is_none_or(|e| e["IsDir"] != dir) {
                    return Err("Missing entry.".into());
                }
                self.remove(&t, dir, data)?;
                json!({})
            }
            "operations/about" if kind == "memory" => {
                return Err("This remote does not support quota.".into());
            }
            "operations/about" => {
                json!({"total":100*GIB,"used":42*GIB,"free":58*GIB,"trashed":0,"other":0})
            }
            "operations/fsinfo" => {
                json!({"Name":t.remote,"Root":t.root,"Features":{"CaseInsensitive":false,"BucketBased":matches!(kind,"b2"|"s3"|"smb"),"BucketBasedRootOK":matches!(kind,"b2"|"s3")}})
            }
            "operations/list" => {
                if item.is_none_or(|e| e["IsDir"] != true) {
                    return Err("Directory not found.".into());
                }
                let mut entries = self.children(&t, p["opt"]["recurse"] == true);
                for e in &mut entries {
                    let path = text(&e["Path"]);
                    if p["opt"]["showEncrypted"] == true && kind == "crypt" {
                        let entry = Target {
                            path: path.into(),
                            ..t.clone()
                        };
                        e["Encrypted"] =
                            json!(leaf(&encrypted(&entry, e["IsDir"] == true, config)));
                    }
                    e["Path"] = json!(
                        relative(&root.path, text(&e["Path"])).ok_or("Outside listing root.")?
                    );
                }
                json!({"list":entries})
            }
            _ => return Err(format!("Unsupported demo operation {method}.")),
        })
    }
}
