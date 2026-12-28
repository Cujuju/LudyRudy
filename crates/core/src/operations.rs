//! Serialized command boundary. A daemon connection owns its inventory and pending writes.
mod browser;
mod inventory;
mod jobs;
mod mounts;
mod paths;
mod profiles;
mod providers;
mod remotes;
#[cfg(test)]
mod tests;
mod transfers;

use crate::rc::Client;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub use browser::browse;
pub(crate) use mounts::options::valid as valid_mount_option;
pub use profiles::offline;
type Reply<T = Value> = Result<T, String>;
pub(crate) const INVENTORY_INTERVAL: Duration = Duration::from_secs(30);

pub(crate) fn valid_directory(remote: &str, path: &str, windows: bool) -> bool {
    paths::valid(remote, windows)
        && paths::relative(path, true, windows).is_ok_and(|canonical| canonical == path)
}

/// Whether rclone accepts `name` for a remote. Windows reserves single letters for drives.
pub fn valid_remote_name(name: &str, windows: bool) -> bool {
    paths::valid(name, windows)
}

pub async fn quota(client: &Client, remote: &Value, windows: bool) -> Reply {
    let name = paths::remote(remote, windows)?;
    let q = client
        .call("operations/about", json!({"fs":format!("{name}:")}))
        .await?;
    Ok(json!({
        "total": q["total"], "used": q["used"], "free": q["free"],
        "trashed": q["trashed"], "other": q["other"]
    }))
}

fn string(value: &Value) -> Reply<&str> {
    value.as_str().ok_or_else(|| "Expected text.".into())
}
fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}
fn array(value: &Value) -> Reply<&[Value]> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| "Invalid rclone response.".into())
}
fn records<'a>(value: &'a Value, key: &str) -> Reply<&'a [Value]> {
    match value.get(key) {
        Some(Value::Null) => Ok(&[]),
        Some(v) => array(v),
        None => Err(format!("Missing rclone response field {key}.")),
    }
}
fn merge(target: &mut Value, patch: &Value) -> Reply<()> {
    let entries = patch.as_object().ok_or("Expected an object.")?;
    if target.is_null() {
        *target = json!({});
    }
    target
        .as_object_mut()
        .ok_or("Expected an object.")?
        .extend(entries.clone());
    Ok(())
}
fn id() -> Value {
    json!(Uuid::new_v4().to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    MountReady(String),
    MountFailed(String),
    JobCompleted(String),
    JobFailed(String),
    DaemonExited,
    ConnectionFailed(String),
}

pub struct Operations {
    pub(crate) events: Vec<Event>,
    pub client: Client,
    pub status: Value,
    pub settings: Value,
    remotes: Value,
    mounts: Value,
    stats: Value,
    bandwidth: Value,
    stale: Value,
    fingerprint: Vec<u8>,
    revision: u64,
    refreshed: Option<Instant>,
    jobs: jobs::Runs,
    retries: HashMap<String, mounts::Retry>,
    prompts: HashMap<String, remotes::Prompt>,
    mount_key: Uuid,
    managed_mounts: HashMap<String, mounts::ManagedMount>,
    demo: bool,
}

impl Operations {
    pub fn new(client: Client, status: Value, settings: Value) -> Self {
        let retries = mounts::pending(&status, &settings);
        let demo = client.is_demo();
        let jobs = jobs::Runs::load(demo);
        Self {
            events: Vec::new(),
            client,
            status,
            settings,
            remotes: json!([]),
            mounts: json!([]),
            stats: Value::Null,
            bandwidth: json!({}),
            stale: json!({}),
            fingerprint: Vec::new(),
            revision: 0,
            refreshed: None,
            jobs,
            demo,
            retries,
            prompts: HashMap::new(),
            mount_key: Uuid::new_v4(),
            managed_mounts: HashMap::new(),
        }
    }
    fn windows(&self) -> bool {
        self.status["hostPlatform"] == "win32"
    }
    fn managed(&self) -> bool {
        !self.demo && self.status["mode"] == "managed"
    }
    fn config(&self) -> Reply<&str> {
        self.status["configId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "This rclone daemon has no saved configuration to bind to.".into())
    }
    async fn verify(&self) -> Reply<()> {
        crate::daemon::verify(&self.client, &self.status).await
    }
    fn observe(&mut self, key: &str, observation: Reply) -> Option<Value> {
        match observation {
            Ok(value) => {
                if let Some(map) = self.stale.as_object_mut() {
                    map.remove(key);
                }
                Some(value)
            }
            Err(error) => {
                self.stale[key] = json!(crate::log::redact(&error));
                None
            }
        }
    }
    pub async fn snapshot(&mut self) -> Reply {
        if self
            .refreshed
            .is_none_or(|t| t.elapsed() >= INVENTORY_INTERVAL)
        {
            self.inventory().await;
        }
        self.auto_mount().await;
        let stats = transfers::stats(&self.client, self.windows()).await;
        if let Some(mut stats) = self.observe("stats", stats) {
            merge(&mut stats, &self.bandwidth)?;
            self.stats = stats;
        }
        if self.jobs.active() {
            let verified = self.verify().await.is_ok();
            self.jobs
                .poll(&self.client, &self.status, verified, &mut self.events)
                .await?;
        }
        let runs = self.jobs.views();
        Ok(
            json!({"daemon":self.status,"settings":self.settings,"remotes":self.remotes,
            "remoteRevision":self.revision,"mounts":self.mounts,"stats":self.stats,"stale":self.stale,
            "jobRuns":runs,"runs":runs}),
        )
    }
    pub async fn invoke(&mut self, method: &str, args: Value) -> Reply {
        let first = &args[0];
        if self.demo && matches!(method, "startAuth" | "authStatus" | "cancelAuth") {
            return Err("Authorization is unavailable in demo mode.".into());
        }
        match method {
            "refresh" => {
                self.refreshed = None;
                self.snapshot().await
            }
            "browse" => browse(&self.client, first).await,
            "mkdir" | "deleteFile" | "purge" | "moveFile" | "moveDirectory" | "uploadFiles"
            | "downloadFile" => self.files(method, &args).await,
            "quota" => quota(&self.client, first, self.windows()).await,
            "completedTransfers" => {
                transfers::history(&self.client, self.windows(), &self.mounts).await
            }
            "bandwidthLimit" => {
                let limit = transfers::limit(&self.client, first).await?;
                if !first.is_null() && self.managed() {
                    self.settings["daemon"]["bwLimit"] = first.clone();
                }
                self.bandwidth = limit;
                Ok(self.bandwidth["bwLimit"].clone())
            }
            "resetStats" => self.client.call("core/stats-reset", json!({})).await,
            "listJobs" => Ok(self.settings["jobs"].clone()),
            "listMountProfiles" => Ok(self.settings["mounts"].clone()),
            "saveJob" | "saveMountProfile" | "deleteMountProfile" | "deleteJob" | "bindProfile" => {
                self.profile(method, &args).await
            }
            "runJob" | "stopJob" => self.job(method, &args).await,
            "mountProfile" | "mountTypes" | "unmount" | "unmountAll" | "revealMount"
            | "unusedDriveLetters" | "listVfs" | "vfsStats" | "vfsRefresh" | "vfsForget" => {
                self.mount_command(method, &args).await
            }
            "authStatus" => Ok(crate::auth::status(string(first)?)),
            "cancelAuth" => {
                crate::auth::cancel(string(first)?).await;
                Ok(Value::Null)
            }
            "generateSecret" => remotes::secret(first),
            "startAuth"
            | "remoteEditor"
            | "remoteFeatures"
            | "testRemote"
            | "createRemote"
            | "createCryptRemote"
            | "updateRemote"
            | "continueRemoteConfig"
            | "deleteRemote" => self.remote_command(method, &args).await,
            _ => Err(format!("Unknown operation {method}.")),
        }
    }
    fn require_bound(&self, entry: &Value) -> Reply<()> {
        if entry["configId"] != self.config()? {
            return Err("Bind this profile to the current rclone configuration first.".into());
        }
        Ok(())
    }
}
