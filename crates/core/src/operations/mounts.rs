use super::*;
use sha2::{Digest, Sha256};
pub(super) mod options;

// rclone reports the resolved filesystem for aliases, not the requested remote.
pub(super) struct ManagedMount {
    identity: Value,
    source: String,
}

const DELAYS: [u64; 6] = [2, 4, 8, 16, 20, 20];
const WINDOW: Duration = Duration::from_secs(90);

pub(super) struct Retry {
    started: Instant,
    next: Instant,
    attempt: usize,
}
pub(super) fn pending(status: &Value, settings: &Value) -> HashMap<String, Retry> {
    let now = Instant::now();
    list(&settings["mounts"])
        .iter()
        .filter(|p| {
            status["mode"] == "managed"
                && p["autoMount"] == true
                && p["configId"].is_string()
                && p["configId"] == status["configId"]
        })
        .map(|p| {
            (
                text(&p["id"]).to_owned(),
                Retry {
                    started: now,
                    next: now,
                    attempt: 0,
                },
            )
        })
        .collect()
}
fn source(p: &Value, windows: bool) -> Reply<String> {
    let name = paths::remote(&p["remote"], windows)?;
    let path = string(&p["remotePath"])?;
    Ok(format!(
        "{name}:{}",
        if windows {
            path.replace('\\', "/")
        } else {
            path.to_owned()
        }
    ))
}
fn host(config: &Value) -> Option<String> {
    let s = config.as_str()?;
    if s.starts_with("managed:") {
        return Some("managed".into());
    }
    let parts: Vec<String> = serde_json::from_str(s.strip_prefix("attached:")?).ok()?;
    parts.first().cloned()
}
fn point(v: &Value, windows: bool) -> Reply<String> {
    paths::absolute(string(&v["mountPoint"])?, windows, true)
}
fn same_point(a: &str, b: &str, local: bool) -> bool {
    a == b
        || local
            && std::fs::canonicalize(a)
                .is_ok_and(|p| std::fs::canonicalize(b).is_ok_and(|q| q == p))
}
pub(super) fn validate_mount(
    p: &mut Value,
    settings: &Value,
    existing: Option<&Value>,
    platform: Option<&str>,
) -> Reply<()> {
    let windows = platform == Some("win32");
    let path = if platform.is_some() {
        let path = point(p, windows)?;
        let owner = host(&p["configId"]);
        for other in list(&settings["mounts"]) {
            if other["id"] == p["id"] {
                continue;
            }
            let other_host = host(&other["configId"]);
            if owner.is_some() && other_host.is_some() && other_host != owner {
                continue;
            }
            if point(other, windows)
                .is_ok_and(|v| v == path || windows && v.eq_ignore_ascii_case(&path))
            {
                return Err("A profile already uses that mount point.".into());
            }
        }
        path
    } else {
        if !existing.is_some_and(|v| v["mountPoint"] == p["mountPoint"]) {
            return Err("Connect to rclone to verify the mount point on its host.".into());
        }
        string(&p["mountPoint"])?.to_owned()
    };
    p["mountPoint"] = json!(path);
    if p["vfsCacheMode"].is_null() {
        p["vfsCacheMode"] = settings["daemon"]["defaultVfsCacheMode"].clone();
    }
    options::build(p, &path, windows)?;
    Ok(())
}
impl Operations {
    pub(super) async fn observe_mounts(&self) -> Reply {
        let reply = self.client.call("mount/listmounts", json!({})).await?;
        let mut mounts = Vec::new();
        for m in records(&reply, "mountPoints")? {
            let fs = string(&m["Fs"])?;
            let mount = string(&m["MountPoint"])?;
            let key = json!([fs, mount, m["MountedOn"]]).to_string();
            let hash = Sha256::new()
                .chain_update(self.mount_key.as_bytes())
                .chain_update(key)
                .finalize();
            let display = paths::describe(fs, self.windows()).0;
            let mut row = json!({"id":format!("{hash:x}"),"mountPoint":mount,"fs":display,"status":"mounted","mountedOn":m["MountedOn"],"profileId":null});
            if let Ok(path) = point(&row, self.windows()) {
                let mut owners = list(&self.settings["mounts"]).iter().filter(|p| {
                    p["configId"] == self.status["configId"]
                        && source(p, self.windows()).is_ok_and(|s| {
                            s == fs
                                || self
                                    .managed_mounts
                                    .get(text(&p["id"]))
                                    .is_some_and(|created| {
                                        created.identity == row["id"] && created.source == s
                                    })
                        })
                        && point(p, self.windows())
                            .is_ok_and(|v| same_point(&v, &path, self.managed()))
                });
                if let Some(p) = owners.next()
                    && owners.next().is_none()
                {
                    row["profileId"] = p["id"].clone();
                }
            }
            mounts.push(row);
        }
        Ok(Value::Array(mounts))
    }
    fn mount_failed(&mut self, id: &Value) {
        if let Ok(profile) = self.saved("mounts", id) {
            self.events
                .push(Event::MountFailed(text(&profile["name"]).to_owned()));
        }
    }
    async fn mount(&mut self, id: &Value) -> Reply {
        let p = self.saved("mounts", id)?;
        self.require_bound(&p)?;
        self.verify().await?;
        let mut path = point(&p, self.windows())?;
        let names = self.client.call("config/listremotes", json!({})).await?;
        if !records(&names, "remotes")?.contains(&p["remote"]) {
            return Err("Unknown rclone remote.".into());
        }
        if self.managed() && !self.windows() {
            tokio::fs::create_dir_all(&path)
                .await
                .map_err(|e| e.to_string())?;
            let resolved = tokio::fs::canonicalize(&path)
                .await
                .map_err(|e| e.to_string())?;
            if !resolved.is_dir() || resolved.parent().is_none() {
                return Err("Invalid mount directory.".into());
            }
            path = resolved.to_string_lossy().into_owned();
        }
        let params = options::build(&p, &path, self.windows())?;
        let mounts = self.observe_mounts().await?;
        let conflicts = list(&mounts)
            .iter()
            .filter(|m| {
                point(m, self.windows()).is_ok_and(|v| {
                    same_point(&v, &path, self.managed())
                        || self.windows() && v.eq_ignore_ascii_case(&path)
                })
            })
            .collect::<Vec<_>>();
        if let [existing] = conflicts.as_slice()
            && existing["profileId"] == *id
        {
            return Ok(existing["mountPoint"].clone());
        }
        if !conflicts.is_empty() {
            return Err("Another filesystem already uses that mount point.".into());
        }
        let types = self.client.call("mount/types", json!({})).await?;
        let supported = records(&types, "mountTypes")?.iter().any(|kind| {
            if params["mountType"].is_null() {
                matches!(text(kind), "mount" | "cmount" | "mount2")
            } else {
                *kind == params["mountType"]
            }
        });
        if !supported {
            return Err("This mount type is unavailable in the daemon.".into());
        }
        self.verify().await?;
        let requested = string(&params["fs"])?.to_owned();
        let reply = self.client.call("mount/mount", params).await?;
        if self.managed()
            && let Ok(observed) = self.observe_mounts().await
            && let Some(created) = list(&observed).iter().find(|m| {
                m["profileId"].is_null()
                    && !text(&m["mountedOn"]).is_empty()
                    && point(m, self.windows()).is_ok_and(|v| same_point(&v, &path, true))
            })
        {
            self.managed_mounts.insert(
                text(id).to_owned(),
                ManagedMount {
                    identity: created["id"].clone(),
                    source: requested,
                },
            );
        }
        self.events
            .push(Event::MountReady(text(&p["name"]).to_owned()));
        Ok(reply.get("mountPoint").cloned().unwrap_or(json!(path)))
    }
    pub(super) async fn auto_mount(&mut self) {
        let now = Instant::now();
        let due = self
            .retries
            .iter()
            .filter(|(_, r)| now >= r.next)
            .map(|(key, _)| key.clone())
            .collect::<Vec<_>>();
        for key in due {
            let Some(mut retry) = self.retries.remove(&key) else {
                continue;
            };
            if retry.started.elapsed() > WINDOW {
                self.mount_failed(&json!(key));
                continue;
            }
            self.refreshed = None;
            if let Err(error) = self.mount(&json!(key)).await {
                let transient = crate::rc::retryable_mount_error(&error);
                if transient && let Some(&delay) = DELAYS.get(retry.attempt) {
                    retry.next = Instant::now() + Duration::from_secs(delay);
                    retry.attempt += 1;
                    if retry.next.duration_since(retry.started) <= WINDOW {
                        self.retries.insert(key, retry);
                        continue;
                    }
                }
                self.mount_failed(&json!(key));
                self.stale["mounts"] = json!(crate::log::redact(&error));
            }
        }
    }
    pub(super) async fn mount_command(&mut self, method: &str, args: &Value) -> Reply {
        match method {
            "unusedDriveLetters" => {
                let mut unused = vec![];
                if cfg!(windows) {
                    for c in 'D'..='Z' {
                        let drive = format!("{c}:\\");
                        if !list(&self.settings["mounts"])
                            .iter()
                            .any(|p| point(p, true).is_ok_and(|v| v == drive))
                            && (self.demo
                                || tokio::fs::metadata(&drive)
                                    .await
                                    .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound))
                        {
                            unused.push(drive);
                        }
                    }
                }
                Ok(json!(unused))
            }
            "mountTypes" => {
                Ok(self.client.call("mount/types", json!({})).await?["mountTypes"].clone())
            }
            "mountProfile" => {
                self.retries.remove(string(&args[0])?);
                self.refreshed = None;
                let result = self.mount(&args[0]).await;
                if result.is_err() {
                    self.mount_failed(&args[0]);
                }
                result
            }
            "unmount" | "revealMount" => {
                let mounts = self.observe_mounts().await?;
                let m = list(&mounts)
                    .iter()
                    .find(|m| m["id"] == args[0])
                    .ok_or("The active mount changed. Refresh and try again.")?;
                self.verify().await?;
                if method == "revealMount" {
                    if !self.managed() {
                        return Err("Open this mount point on the rclone host.".into());
                    }
                    return Ok(json!(point(m, self.windows())?));
                }
                self.retries.remove(text(&m["profileId"]));
                self.refreshed = None;
                let result = self
                    .client
                    .call("mount/unmount", json!({"mountPoint":m["mountPoint"]}))
                    .await?;
                self.managed_mounts.remove(text(&m["profileId"]));
                Ok(result)
            }
            "unmountAll" => {
                self.verify().await?;
                self.retries.clear();
                self.refreshed = None;
                let result = self.client.call("mount/unmountall", json!({})).await?;
                self.managed_mounts.clear();
                Ok(result)
            }
            "listVfs" => {
                let reply = self.client.call("vfs/list", json!({})).await?;
                Ok(json!(
                    records(&reply, "vfses")?
                        .iter()
                        .map(|fs| paths::describe(text(fs), self.windows()).0)
                        .collect::<Vec<_>>()
                ))
            }
            _ => {
                let name = paths::remote(&args[0], self.windows())?;
                let path = paths::relative(text(&args[1]), true, self.windows())?;
                let mut request = json!({"fs":format!("{name}:{path}")});
                if method == "vfsStats" {
                    let reply = self.client.call("vfs/stats", request).await?;
                    return Ok(
                        json!({"inUse":reply["inUse"],"files":reply["metadataCache"]["files"],"dirs":reply["metadataCache"]["dirs"]}),
                    );
                }
                let dir = paths::relative(text(&args[2]), true, self.windows())?;
                if !dir.is_empty() {
                    request["dir"] = json!(dir);
                }
                self.verify().await?;
                if method == "vfsForget" {
                    return self.client.call("vfs/forget", request).await;
                }
                request["recursive"] = json!((args[3] == true).to_string());
                let reply = self.client.call("vfs/refresh", request).await?;
                if reply["result"][dir] != "OK" {
                    return Err("rclone could not refresh the mount cache.".into());
                }
                Ok(Value::Null)
            }
        }
    }
}
