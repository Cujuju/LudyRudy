use super::{dead, dead_pid, hash, lock_path, new_record, pid};
use crate::profile::write_atomic;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// RC access for the running managed daemon, removed when its lease is released.
pub(super) struct Session(PathBuf);
impl Session {
    /// One file per config, so using another config keeps this one recoverable.
    fn path(profile: &Path, config: &Path) -> PathBuf {
        profile.join(format!(
            "rclone-session-{}.json",
            hash(&config.to_string_lossy())
        ))
    }
    pub fn save(
        profile: &Path,
        config: &Path,
        token: &str,
        endpoint: &str,
        auth: &str,
    ) -> Result<Self, String> {
        let path = Self::path(profile, config);
        let record = json!({"token":token,"endpoint":endpoint,"auth":auth});
        write_atomic(&path, record.to_string().as_bytes())?;
        Ok(Self(path))
    }
    fn load(profile: &Path, config: &Path, token: &Value) -> Option<(String, String)> {
        let bytes = fs::read(Self::path(profile, config)).ok()?;
        let record: Value = serde_json::from_slice(&bytes).ok()?;
        (token.is_string() && record["token"] == *token).then_some(())?;
        Some((
            record["endpoint"].as_str()?.into(),
            record["auth"].as_str()?.into(),
        ))
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// A daemon whose app exited without stopping it.
pub(crate) struct Orphan {
    pub pid: u32,
    /// Endpoint and credentials. Missing if the app exited before rclone announced its port or used another profile.
    pub rc: Option<(String, String)>,
}
impl Orphan {
    pub async fn find(config: &Path) -> Result<Option<Self>, String> {
        let Some(old) = fs::read(lock_path(config))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .filter(|old| dead_pid(&old["pid"]) && pid(&old["childPid"]).is_some())
        else {
            return Ok(None);
        };
        let current = new_record("daemon").await?;
        Ok(Self::from_record(
            &current,
            &old,
            &crate::profile::dir()?,
            config,
        ))
    }

    fn from_record(current: &Value, old: &Value, profile: &Path, config: &Path) -> Option<Self> {
        let same_host = ["machine", "boot", "pidNamespace"]
            .iter()
            .all(|key| old[key].is_string() && old[key] == current[key]);
        if !same_host || !old["token"].is_string() || !dead_pid(&old["pid"]) {
            return None;
        }
        let orphan = Self {
            pid: pid(&old["childPid"])?,
            rc: Session::load(profile, config, &old["token"]),
        };
        (!orphan.exited()).then_some(orphan)
    }

    pub fn exited(&self) -> bool {
        dead(self.pid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::tests::exited_pid;
    use serde_json::json;

    #[test]
    fn requires_a_dead_app_and_live_child_on_this_boot() {
        let current = json!({"machine":"m","boot":"b","pidNamespace":"n"});
        let old = json!({"machine":"m","boot":"b","pidNamespace":"n","token":"t",
            "pid":exited_pid(),"childPid":std::process::id()});
        let profile = tempfile::tempdir().unwrap();
        let (a, b) = (Path::new("/a.conf"), Path::new("/b.conf"));
        let find = |old: &Value| Orphan::from_record(&current, old, profile.path(), a);
        assert!(find(&old).unwrap().rc.is_none());
        let save = |config, token| {
            Session::save(
                profile.path(),
                config,
                token,
                "http://127.0.0.1:1/",
                "user:pass",
            )
        };
        let session = save(a, "t").unwrap();
        let _other_config = save(b, "u").unwrap();
        let orphan = find(&old).unwrap();
        assert_eq!(orphan.pid, std::process::id());
        assert!(orphan.rc.is_some());
        for (key, value) in [
            ("pid", json!(std::process::id())),
            ("childPid", json!(exited_pid())),
            ("childPid", Value::Null),
            ("machine", json!("other")),
            ("boot", json!("other")),
            ("boot", Value::Null),
            ("pidNamespace", json!("other")),
            ("token", Value::Null),
        ] {
            let mut changed = old.clone();
            changed[key] = value;
            assert!(find(&changed).is_none(), "{key}");
        }
        let mut replaced = old.clone();
        replaced["token"] = json!("other");
        assert!(find(&replaced).unwrap().rc.is_none());
        drop(session);
        assert!(find(&old).unwrap().rc.is_none());
    }
}
