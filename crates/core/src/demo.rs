//! Disposable RC fixtures. No real files, remote requests or credentials.
mod config;
mod files;
#[cfg(test)]
mod tests;
mod transfers;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use uuid::Uuid;

const STAMP: &str = "2026-11-20T18:45:00Z";
const CONFIG: &str = "/demo/rclone.conf";
const MIB: u64 = 1024 * 1024;
const GIB: u64 = MIB * 1024;
const JOB_DELAY: Duration = Duration::from_millis(500);
fn fixtures() -> Value {
    serde_json::from_str(include_str!("fixtures.json")).expect("demo fixture")
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn point(letter: &str, name: &str) -> String {
    if cfg!(windows) {
        format!("{letter}:\\")
    } else {
        format!("/tmp/ludy-demo/{name}")
    }
}
pub fn settings() -> Value {
    let mut settings = crate::profile::defaults();
    settings["general"]["theme"] = json!("tonal");
    settings["notifications"]["daemonErrors"] = json!(false);
    let mut seed = fixtures();
    for (i, (letter, name)) in [("V", "Vault"), ("X", "Archive"), ("M", "Media")]
        .iter()
        .enumerate()
    {
        seed["mounts"][i]["mountPoint"] = json!(point(letter, name));
    }
    for key in ["mounts", "jobs"] {
        for row in seed[key].as_array_mut().unwrap() {
            if row.get("configId").is_none() {
                row["configId"] = json!("demo");
            }
        }
        settings[key] = seed[key].take();
    }
    settings
}
pub fn status() -> Value {
    json!({"state":"running","attached":true,"mode":"attached","endpoint":"http://127.0.0.1:5572/","sessionId":"demo","configId":"demo","configPath":CONFIG,
    "hostPlatform":if cfg!(windows){"win32"}else if cfg!(target_os="macos"){"darwin"}else{"linux"},
    "mountTypes":if cfg!(windows){vec!["cmount"]}else if cfg!(target_os="macos"){if cfg!(target_arch="aarch64"){vec!["cmount","nfsmount"]}else{vec!["cmount","mount2","nfsmount"]}}else{vec!["mount","mount2","nfsmount"]},"version":"v1.76.1","configEncrypted":false})
}

struct Job {
    start: Instant,
    method: String,
    args: Value,
    result: Option<Result<Value, String>>,
}
pub(crate) struct Demo {
    data: Value,
    order: Vec<String>,
    mounts: Vec<Value>,
    jobs: Vec<Job>,
    history: Vec<Value>,
    stats: Value,
    limit: Value,
    files: files::Files,
}
impl Default for Demo {
    fn default() -> Self {
        let mut data = fixtures();
        data["remotes"]["gdrive"]["token"] =
            json!(json!({"access_token":Uuid::new_v4().to_string()}).to_string());
        data["remotes"]["gdrive-vault"]["password"] = json!(Uuid::new_v4().to_string());
        let files = files::Files::new(&data);
        let stats = json!({"bytes":768*MIB,"totalBytes":GIB,"speed":8*MIB,"eta":32,"transfers":2,"totalTransfers":3,"checks":12,"errors":0,"transferring":[data["transfer"]]});
        let history = vec![
            json!({"name":"Photos/reports.zip","srcFs":"gdrive:","dstFs":"gdrive-vault:Archive","size":512*MIB,"bytes":512*MIB,"checked":false,"started_at":STAMP,"completed_at":STAMP}),
        ];
        Self {
            data,
            order: [
                "gdrive",
                "gdrive-vault",
                "b2-backups",
                "s3-media",
                "nas-sftp",
            ]
            .map(String::from)
            .into(),
            stats,
            history,
            limit: transfers::limit("off").unwrap(),
            files,
            jobs: vec![],
            mounts: vec![
                json!({"Fs":"gdrive-vault:","MountPoint":point("V","Vault"),"MountedOn":STAMP}),
            ],
        }
    }
}
impl Demo {
    pub(crate) fn call(&mut self, method: &str, p: &Value) -> Result<Value, String> {
        if p["_async"] == true {
            let mut args = p.clone();
            args["_async"] = json!(false);
            self.jobs.push(Job {
                start: Instant::now(),
                args,
                method: method.to_owned(),
                result: None,
            });
            return Ok(json!({"jobid":self.jobs.len(),"executeId":"demo"}));
        }
        let name = text(&p["name"]);
        let mp = &p["mountPoint"];
        let fs = text(&p["fs"]);
        Ok(match method {
            "core/command" => json!({"error":false,"result":"[]"}),
            "core/obscure" => json!({"obscured":format!("{:x}",Sha256::digest(text(&p["clear"])))}),
            "core/pid" => json!({"pid":std::process::id()}),
            "rc/noop" => p.clone(),
            "core/version" => {
                json!({"version":"v1.76.1","os":if cfg!(target_os="macos"){"darwin"}else{std::env::consts::OS}})
            }
            "job/list" => {
                json!({"executeId":"demo","jobids":(1..=self.jobs.len()).collect::<Vec<_>>()})
            }
            "job/status" | "job/stop" => {
                let id = p["jobid"].as_u64().ok_or("Missing job ID")? as usize;
                let i = id.checked_sub(1).ok_or("Invalid job ID")?;
                let j = self.jobs.get_mut(i).ok_or("Unknown job")?;
                if j.result.is_none() {
                    if method == "job/stop" {
                        j.result = Some(Err("job stopped".into()));
                    } else if j.start.elapsed() >= JOB_DELAY {
                        let (method, args) = (j.method.clone(), j.args.clone());
                        self.jobs[i].result = Some(self.call(&method, &args));
                    }
                }
                let result = self.jobs[i].result.as_ref();
                json!({"id":id,"executeId":"demo","finished":result.is_some(),"success":result.is_some_and(Result::is_ok),"error":result.and_then(|r|r.as_ref().err()).map(String::as_str).unwrap_or("")})
            }
            "config/paths" => json!({"config":CONFIG,"cache":"/demo/cache","temp":"/demo/tmp"}),
            "config/listremotes" => json!({"remotes":self.order}),
            "config/dump" => self.data["remotes"].clone(),
            "config/get" => self.data["remotes"][name].clone(),
            "config/providers" => json!({"providers":self.data["providers"]}),
            "config/create" | "config/update" | "config/delete" => return self.config(method, p),
            "core/bwlimit" => {
                if let Some(rate) = p["rate"].as_str() {
                    self.limit = transfers::limit(rate)?;
                }
                self.limit.clone()
            }
            "core/stats" => self.stats.clone(),
            "core/stats-reset" => {
                self.stats = json!({"bytes":0,"eta":null,"totalBytes":0,"speed":0,"transfers":0,"totalTransfers":0,"checks":0,"errors":0});
                self.history.clear();
                json!({})
            }
            "core/transferred" => json!({"transferred":self.history}),
            "mount/types" => json!({"mountTypes":status()["mountTypes"]}),
            "mount/listmounts" => json!({"mountPoints":self.mounts}),
            "mount/mount" => {
                self.files.target(&p["fs"])?;
                if self.mounts.iter().any(|m| m["MountPoint"] == *mp) {
                    return Err("Mount point already in use.".into());
                }
                self.mounts.push(
                    json!({"Fs":fs,"MountPoint":mp,"MountedOn":chrono::Utc::now().to_rfc3339()}),
                );
                json!({"mountPoint":mp})
            }
            "mount/unmount" => {
                self.mounts.retain(|m| m["MountPoint"] != *mp);
                json!({})
            }
            "mount/unmountall" => {
                self.mounts.clear();
                json!({})
            }
            "vfs/list" => json!({"vfses":self.mounts.iter().map(|m|&m["Fs"]).collect::<Vec<_>>()}),
            "vfs/refresh" | "vfs/forget" | "vfs/stats" => {
                if self.mounts.iter().filter(|m| m["Fs"] == fs).count() != 1 {
                    return Err("No unique mount cache matches this filesystem.".into());
                }
                let dir = text(&p["dir"]);
                let t = self.files.target(&p["fs"])?.sub(dir);
                let found = self.files.item(&t).is_some_and(|v| v["IsDir"] == true);
                if method == "vfs/refresh" {
                    json!({"result":{(dir):if found{"OK"}else{"file does not exist"}}})
                } else if method == "vfs/forget" {
                    json!({"forgotten":[dir]})
                } else {
                    let entries = self.files.children(&t, true);
                    let dirs = entries.iter().filter(|e| e["IsDir"] == true).count();
                    json!({"inUse":0,"metadataCache":{"files":entries.len()-dirs,"dirs":dirs}})
                }
            }
            "fscache/clear" => json!({}),
            "operations/movefile"
            | "operations/copyfile"
            | "sync/sync"
            | "sync/copy"
            | "sync/move" => return self.transfer(method, p),
            method if method.starts_with("operations/") => {
                return self.files.request(method, p, &self.data);
            }
            _ => return Err(format!("{method} is unavailable in the isolated demo.")),
        })
    }
}
