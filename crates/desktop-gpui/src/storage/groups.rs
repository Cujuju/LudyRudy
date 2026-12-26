use super::*;
use std::collections::{HashMap, HashSet};

pub(super) struct Route<'a> {
    pub profile: &'a Value,
    pub active: &'a Value,
}
impl Route<'_> {
    pub fn key(&self) -> String {
        if self.profile.is_null() {
            format!("active:{}", string(&self.active["id"]))
        } else {
            format!("profile:{}", string(&self.profile["id"]))
        }
    }
    pub fn name(&self) -> &str {
        self.profile["name"]
            .as_str()
            .unwrap_or_else(|| self.point())
    }
    pub fn point(&self) -> &str {
        self.active["mountPoint"]
            .as_str()
            .unwrap_or_else(|| string(&self.profile["mountPoint"]))
    }
    pub fn path(&self) -> &str {
        self.profile["remotePath"].as_str().unwrap_or_else(|| {
            string(&self.active["fs"])
                .split_once(':')
                .map_or("", |(_, p)| p)
        })
    }
    pub fn status(&self, stats: &Value) -> String {
        if self.active.is_null() {
            return if self.profile["readOnly"] == true {
                "Saved · Read-only"
            } else {
                "Saved"
            }
            .into();
        }
        if self.active["status"] != "mounted" {
            return text(&self.active["status"]);
        }
        let spec = string(&self.active["fs"]).trim_end_matches('/');
        let mut sum = None;
        for item in list(&stats["transferring"]) {
            if ["srcFs", "dstFs"].iter().any(|&key| {
                string(&item[key]).strip_prefix(spec).is_some_and(|rest| {
                    spec.ends_with(':') || rest.is_empty() || rest.starts_with('/')
                })
            }) {
                *sum.get_or_insert(0.) += item["speed"].as_f64().unwrap_or(0.);
            }
        }
        if let Some(total) = sum {
            return format!("{}/s", bytes(total));
        }
        if self.profile["autoMount"] == true {
            "Auto-mount on".into()
        } else {
            "Mounted".into()
        }
    }
}
pub(super) struct Node<'a> {
    pub remote: &'a Value,
    pub routes: Vec<Route<'a>>,
}
impl Node<'_> {
    pub fn name(&self) -> &str {
        string(&self.remote["name"])
    }
}
pub(super) type Group<'a> = Vec<Node<'a>>;
pub(super) struct Groups<'a> {
    pub roots: Vec<Group<'a>>,
    pub other: Vec<Route<'a>>,
}
impl<'a> Groups<'a> {
    pub fn new(data: &'a Value, mounted_only: bool) -> Self {
        let remotes = list(&data["remotes"]);
        let mounts = list(&data["mounts"]);
        let mut parents = HashMap::new();
        let mut children: HashMap<&str, Vec<&Value>> = HashMap::new();
        let by_name: HashSet<_> = remotes.iter().map(|r| string(&r["name"])).collect();
        for remote in remotes {
            let name = string(&remote["name"]);
            let target = string(&remote["targetRemote"]);
            if remote["isCrypt"] != true || !by_name.contains(target) {
                continue;
            }
            let mut ancestor = target;
            while let Some(&parent) = parents.get(ancestor) {
                ancestor = parent;
            }
            if ancestor == name {
                continue;
            }
            parents.insert(name, target);
            children.entry(target).or_default().push(remote);
        }
        let mut routes: HashMap<&str, Vec<Route>> = HashMap::new();
        let mut other = Vec::new();
        let mut matched = HashSet::new();
        let mut visible = HashSet::new();
        for profile in list(&data["settings"]["mounts"]) {
            let active = mounts
                .iter()
                .find(|m| m["profileId"] == profile["id"])
                .unwrap_or(&Value::Null);
            if active.is_null() && mounted_only {
                continue;
            }
            let name = string(&profile["remote"]);
            let route = Route { profile, active };
            if !active.is_null() {
                matched.insert(string(&active["id"]));
            }
            if by_name.contains(name)
                && profile["configId"].is_string()
                && profile["configId"] == data["daemon"]["configId"]
            {
                routes.entry(name).or_default().push(route);
            } else {
                other.push(route);
            }
        }
        for active in mounts {
            let name = string(&active["fs"]).split(':').next().unwrap_or_default();
            if by_name.contains(name) {
                let mut ancestor = name;
                visible.insert(ancestor);
                while let Some(&parent) = parents.get(ancestor) {
                    visible.insert(parent);
                    ancestor = parent;
                }
            }
            if matched.contains(string(&active["id"])) {
                continue;
            }
            let route = Route {
                active,
                profile: &Value::Null,
            };
            if by_name.contains(name) {
                routes.entry(name).or_default().push(route);
            } else {
                other.push(route);
            }
        }
        let mut roots = Vec::new();
        for root in remotes
            .iter()
            .filter(|r| !parents.contains_key(string(&r["name"])))
        {
            let mut stack = vec![root];
            let mut group = Vec::new();
            while let Some(remote) = stack.pop() {
                let name = string(&remote["name"]);
                if mounted_only && !visible.contains(name) {
                    continue;
                }
                if let Some(items) = children.get(name) {
                    stack.extend(items.iter().rev().copied());
                }
                group.push(Node {
                    remote,
                    routes: routes.remove(name).unwrap_or_default(),
                });
            }
            if !group.is_empty() {
                roots.push(group);
            }
        }
        Self { roots, other }
    }
    pub fn selection(&self, view: &Value) -> Option<(&Group<'a>, &Node<'a>, Option<&Route<'a>>)> {
        let name = &view["selectedRemote"];
        let group = self
            .roots
            .iter()
            .find(|g| g.iter().any(|n| n.remote["name"] == *name))
            .or_else(|| self.roots.first())?;
        let node = group
            .iter()
            .find(|n| n.remote["name"] == *name)
            .or_else(|| group.iter().find(|n| !n.routes.is_empty()))
            .unwrap_or(&group[0]);
        let route = node
            .routes
            .iter()
            .find(|r| view["selectedRoute"] == r.key())
            .or_else(|| node.routes.first());
        Some((group, node, route))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cycles_do_not_hide_mounted_children_or_duplicate_profiles() {
        let data = json!({"remotes":[{"name":"child","targetRemote":"parent","isCrypt":true},{"name":"parent","targetRemote":"child","isCrypt":true},{"name":"elsewhere"}],
            "daemon":{"configId":"main"},"settings":{"mounts":[{"configId":"main","id":"a","remote":"child"},{"configId":"other","id":"b","remote":"parent"}]},
            "mounts":[{"id":"x","profileId":"a","fs":"child:foo","mountPoint":"X:"}]});
        let tree = Groups::new(&data, true);
        assert_eq!(tree.roots.len(), 1);
        assert_eq!(tree.roots[0].len(), 2);
        let (_, node, route) = tree.selection(&Value::Null).unwrap();
        assert_eq!(node.name(), "child");
        assert_eq!(node.routes.len(), 1);
        assert_eq!(route.unwrap().point(), "X:");
        assert_eq!(Groups::new(&data, false).other.len(), 1);
    }
}
