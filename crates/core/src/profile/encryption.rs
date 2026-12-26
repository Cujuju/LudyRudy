use super::{
    Lease, argument, canonical, command, configured_path, credentials, read, write_atomic,
};
use crate::installer;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, time::timeout};

const HEADER: usize = 256;
const MARKER: &str = "RCLONE_ENCRYPT_V0:";
const CONFIG_TIMEOUT: Duration = Duration::from_secs(10);
const FAILURE: &str = "rclone could not read or change the config encryption.";
const CONFLICT: &str = "The rclone config changed during encryption setup. Try again.";
const INTERRUPTED: &str = "The rclone config changed after an interrupted encryption update. Unlock or set the config password again.";

pub(crate) fn encrypted(path: &Path) -> Result<bool, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    let mut header = Vec::new();
    file.take(HEADER as u64)
        .read_to_end(&mut header)
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&header)
        .lines()
        .any(|line| line == MARKER))
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn key(path: &Path) -> Result<String, String> {
    let profile = canonical(&super::dir()?)?;
    let id = digest(format!("{}\0{}", profile.display(), path.display()).as_bytes());
    Ok(format!("LudyRudy/rclone/{id}"))
}

#[derive(Serialize, Deserialize)]
struct Pending {
    before: Option<String>,
    after: String,
    password: Option<String>,
}

pub(crate) fn password(path: &Path) -> Result<Option<String>, String> {
    let key = key(path)?;
    let pending = format!("{key}/pending");
    if let Some(record) = credentials::read(&pending)? {
        let entry: Pending = serde_json::from_str(&record).map_err(|_| INTERRUPTED)?;
        let current = read(path)?.as_deref().map(digest);
        if current.as_ref() == Some(&entry.after) {
            credentials::store(&key, entry.password.as_deref())?;
        } else if current != entry.before {
            return Err(INTERRUPTED.into());
        }
        credentials::store(&pending, None)?;
    }
    credentials::read(&key)
}

async fn run(
    binary: &Path,
    stage: &Path,
    args: &[&str],
    pass: Option<&str>,
    input: Option<&str>,
) -> Result<(), String> {
    let mut child = command(binary)
        .args(args)
        .arg("--config")
        .arg(stage)
        .env("RCLONE_CONFIG_PASS", pass.unwrap_or_default())
        .env("RCLONE_PASSWORD_COMMAND", "")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILURE)?;
    let result = timeout(CONFIG_TIMEOUT, async {
        if let Some(password) = input {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(format!("{password}\n{password}\n").as_bytes())
                .await?;
        }
        child.wait().await
    })
    .await;
    if matches!(result,Ok(Ok(status)) if status.success()) {
        Ok(())
    } else {
        Err(FAILURE.into())
    }
}

fn validate(pass: Option<&str>) -> Result<(), String> {
    if pass.is_some_and(|s| s.trim().is_empty() || s.contains(['\0', '\n', '\r'])) {
        return Err("Enter a non-empty config password without line breaks.".into());
    }
    Ok(())
}

pub async fn set_password(pass: Option<&str>) -> Result<(), String> {
    validate(pass)?;
    let settings = super::load()?;
    if argument("--rclone-endpoint").is_some() || settings["daemon"]["endpoint"] != "" {
        return Err("Config encryption is available for the managed daemon.".into());
    }
    let (binary, _) = installer::resolve(&settings)?;
    let configured = configured_path(&settings, "configPath", "rclone.conf")?;
    let lease = Lease::acquire(&configured, "encryption").await?;
    let path = &lease.path;
    let original = read(path)?;
    let unchanged = || {
        if canonical(&configured)? != *path || read(path)? != original {
            return Err(CONFLICT.to_string());
        }
        Ok(())
    };
    let dir = tempfile::Builder::new()
        .prefix(".rclone-encryption-")
        .tempdir_in(path.parent().unwrap())
        .map_err(|e| e.to_string())?;
    let stage = dir.path().join("rclone.conf");
    write_atomic(&stage, original.as_deref().unwrap_or_default())?;
    let was_encrypted = encrypted(&stage)?;
    let key = key(path)?;
    let pending = format!("{key}/pending");
    let old = match password(path) {
        Err(e) if e == INTERRUPTED && (!was_encrypted || pass.is_some()) => None,
        other => other?,
    };
    let verify = ["listremotes", "--ask-password=false"];
    if was_encrypted
        && (old.is_none()
            || run(&binary, &stage, &verify, old.as_deref(), None)
                .await
                .is_err())
    {
        if pass.is_none() {
            return Err("Supply the existing encryption password before removing it.".into());
        }
        run(&binary, &stage, &verify, pass, None).await?;
        unchanged()?;
        credentials::store(&key, pass)?;
        credentials::store(&pending, None)?;
        return Ok(());
    }
    if pass.is_some_and(|s| s != s.trim()) {
        return Err("A new config password cannot start or end with whitespace.".into());
    }
    let action = if pass.is_none() { "remove" } else { "set" };
    run(
        &binary,
        &stage,
        &["config", "encryption", action],
        old.as_deref(),
        pass,
    )
    .await?;
    if encrypted(&stage)? != pass.is_some() {
        return Err("rclone did not apply the requested config encryption.".into());
    }
    run(&binary, &stage, &verify, pass, None).await?;
    #[cfg(unix)]
    if original.is_some() {
        let mode = fs::metadata(path).map_err(|e| e.to_string())?.permissions();
        fs::set_permissions(&stage, mode).map_err(|e| e.to_string())?;
    }
    let journal = Pending {
        before: original.as_deref().map(digest),
        after: digest(&fs::read(&stage).map_err(|e| e.to_string())?),
        password: pass.map(str::to_owned),
    };
    unchanged()?;
    credentials::store(
        &pending,
        Some(&serde_json::to_string(&journal).map_err(|_| FAILURE)?),
    )?;
    unchanged()?;
    if original.is_some() {
        fs::rename(&stage, path)
    } else {
        fs::hard_link(&stage, path)
    }
    .map_err(|_| CONFLICT)?;
    credentials::store(&key, pass)?;
    credentials::store(&pending, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires the pinned binary in RCLONE_CONTRACT_BIN and an available OS credential store"]
    async fn managed_round_trip() -> Result<(), String> {
        let binary = std::env::var("RCLONE_CONTRACT_BIN").map_err(|e| e.to_string())?;
        let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
        crate::profile::init_dir(temp.path().to_owned())?;
        let mut settings = crate::profile::defaults();
        settings["daemon"]["binaryPath"] = serde_json::json!(binary);
        crate::prereqs::validate(&settings, &serde_json::json!({"binaryPath":binary})).await?;
        let local = crate::prereqs::status(&settings).await;
        assert_eq!(local["rcloneVersion"], "v1.76.1");
        assert_eq!(local["rclonePath"], binary);
        assert!(local["mountBackend"]["available"].is_boolean());
        crate::profile::save(&settings)?;
        let config = canonical(&temp.path().join("rclone.conf"))?;
        write_atomic(&config, b"[fixture]\ntype = local\n")?;
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = credentials::store(&self.0, None);
                let _ = credentials::store(&format!("{}/pending", self.0), None);
            }
        }
        let _cleanup = Cleanup(key(&config)?);
        let pass = uuid::Uuid::new_v4().to_string();
        for next in [Some(pass.as_str()), None] {
            set_password(next).await?;
            assert_eq!(encrypted(&config)?, next.is_some());
            assert_eq!(password(&config)?.as_deref(), next);
            let mut daemon = crate::daemon::Daemon::start().await?;
            assert_eq!(daemon.status["version"], "v1.76.1");
            assert!(!daemon.refresh_attached().await?);
            daemon.verify().await?;
            assert!(Lease::acquire(&config, "encryption").await.is_err());
            let remotes = daemon
                .client
                .call("config/listremotes", serde_json::json!({}))
                .await?;
            assert!(
                remotes["remotes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|name| name == "fixture")
            );
            assert!(
                !daemon
                    .logs()
                    .iter()
                    .any(|entry| entry.to_string().contains(&pass))
            );
            daemon.stop().await;
            assert_eq!(daemon.status["state"], "stopped");
        }
        Ok(())
    }
    #[test]
    fn marker_is_a_complete_line_and_password_is_one_line() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("rclone.conf");
        assert!(!encrypted(&path).unwrap());
        fs::write(&path, "# RCLONE_ENCRYPT_V0:\n").unwrap();
        assert!(!encrypted(&path).unwrap());
        fs::write(&path, "# Header\r\nRCLONE_ENCRYPT_V0:\r\n").unwrap();
        assert!(encrypted(&path).unwrap());
        for invalid in [" ", "line\nbreak", "n\0ul"] {
            assert!(validate(Some(invalid)).is_err())
        }
    }
}
