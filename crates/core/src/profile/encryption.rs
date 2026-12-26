use super::{
    Lease, argument, canonical, command, configured_path, credentials, read, write_atomic,
};
use crate::installer;
use serde::{Deserialize, Serialize};
use serde_json::Value;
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
fn scoped_key(profile: &Path, path: &Path) -> String {
    let id = digest(format!("{}\0{}", profile.display(), path.display()).as_bytes());
    format!("LudyRudy/rclone/{id}")
}
fn key(path: &Path) -> Result<String, String> {
    Ok(scoped_key(&canonical(&super::dir()?)?, path))
}

// Electron hashes the canonical path in settingsStore.ts. Its files stay opaque.
fn electron_record(profile: &Path, path: &Path) -> bool {
    let name = format!(
        "rclone-secret-{}",
        digest(path.to_string_lossy().as_bytes())
    );
    profile.join(&name).is_file()
        || profile.join(format!("{name}.pending")).is_file()
        || profile.join("rclone-secret").is_file()
}

#[derive(Debug, PartialEq)]
pub(crate) enum ConfigAccess {
    Plain,
    Protected,
    Locked { electron: bool },
}

impl ConfigAccess {
    pub(crate) async fn inspect(settings: &Value, startup_failed: bool) -> Result<Self, String> {
        let path = canonical(&configured_path(settings, "configPath", "rclone.conf")?)?;
        if !encrypted(&path)? {
            return Ok(Self::Plain);
        }
        let key = key(&path)?;
        // Only a lease holder may resolve an interrupted change.
        if credentials::read(&format!("{key}/pending"))?.is_none()
            && let Some(stored) = credentials::read(&key)?.filter(|p| !p.is_empty())
            && (!startup_failed
                || run(
                    &installer::resolve(settings)?.0,
                    &path,
                    &VERIFY,
                    Some(&stored),
                    None,
                )
                .await
                .is_ok())
        {
            return Ok(Self::Protected);
        }
        Ok(Self::Locked {
            electron: electron_record(&super::dir()?, &path),
        })
    }
}

const VERIFY: [&str; 2] = ["listremotes", "--ask-password=false"];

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
    let settings = super::load()?;
    apply_password(&settings, pass, false).await
}

pub(crate) async fn apply_password(
    settings: &Value,
    pass: Option<&str>,
    unlock: bool,
) -> Result<(), String> {
    validate(pass)?;
    if settings["daemon"] != super::load()?["daemon"] {
        return Err(CONFLICT.into());
    }
    if argument("--rclone-endpoint").is_some() || settings["daemon"]["endpoint"] != "" {
        return Err("Config encryption is available for the managed daemon.".into());
    }
    let (binary, _) = installer::resolve(settings)?;
    let configured = configured_path(settings, "configPath", "rclone.conf")?;
    let lease = Lease::acquire(&configured, "encryption").await?;
    let path = &lease.path;
    let original = read(path)?;
    let unchanged = || {
        if canonical(&configured)? != *path
            || read(path)? != original
            || settings["daemon"] != super::load()?["daemon"]
        {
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
    if unlock {
        if !was_encrypted || pass.is_none() {
            return Err(CONFLICT.into());
        }
        run(&binary, &stage, &VERIFY, pass, None).await.map_err(
            |_| "Could not unlock rclone.conf. Check the existing config password and try again.",
        )?;
        unchanged()?;
        credentials::store(&key, pass)?;
        credentials::store(&pending, None)?;
        return Ok(());
    }
    let old = match password(path) {
        Err(e) if e == INTERRUPTED && (!was_encrypted || pass.is_some()) => None,
        other => other?,
    };
    if was_encrypted
        && (old.is_none()
            || run(&binary, &stage, &VERIFY, old.as_deref(), None)
                .await
                .is_err())
    {
        return Err(crate::daemon::LOCKED.into());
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
    run(&binary, &stage, &VERIFY, pass, None).await?;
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
mod tests;
