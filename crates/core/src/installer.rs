//! Download official rclone archives and verify the GitHub release digest before extraction.
use crate::profile::{self, argument, command};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, time::timeout};

const RELEASE: &str = "https://api.github.com/repos/rclone/rclone/releases/latest";
const RELEASE_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);
const EXE: &str = if cfg!(windows) {
    "rclone.exe"
} else {
    "rclone"
};
const INVALID_RELEASE: &str = "Could not verify the stable rclone release.";
const MANAGED_ONLY: &str = "Only the LudyRudy copy of rclone can be updated.";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn target() -> Result<(&'static str, &'static str), String> {
    match (env::consts::OS, env::consts::ARCH) {
        ("windows", "x86_64") => Ok(("win32-x64", "windows-amd64")),
        ("linux", "x86_64") => Ok(("linux-x64", "linux-amd64")),
        ("macos", "x86_64") => Ok(("darwin-x64", "osx-amd64")),
        ("macos", "aarch64") => Ok(("darwin-arm64", "osx-arm64")),
        (os, arch) => Err(format!("Unsupported rclone target: {os}-{arch}.")),
    }
}

fn stable(tag: &str) -> Option<[u64; 3]> {
    let mut parts = tag.strip_prefix('v')?.split('.');
    let mut numbers = [0; 3];
    for n in &mut numbers {
        let part = parts.next()?;
        if (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *n = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}

fn executable(path: &Path) -> bool {
    let file = path.is_absolute() && path.is_file();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        const EXECUTE: u32 = 0o111;
        file && path
            .metadata()
            .is_ok_and(|m| m.permissions().mode() & EXECUTE != 0)
    }
    #[cfg(windows)]
    {
        file
    }
}

fn root() -> Result<PathBuf, String> {
    Ok(profile::dir()?.join("rclone").join(target()?.0))
}

fn installed(directory: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let mut versions = Vec::new();
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(versions),
        Err(e) => return Err(e.to_string()),
    };
    for entry in entries.flatten() {
        let tag = entry.file_name().to_string_lossy().into_owned();
        let exe = entry.path().join(EXE);
        if stable(&tag).is_some() && entry.file_type().is_ok_and(|t| t.is_dir()) && executable(&exe)
        {
            versions.push((tag, exe));
        }
    }
    versions.sort_by_key(|(tag, _)| std::cmp::Reverse(stable(tag)));
    Ok(versions)
}

pub(crate) fn resolve(settings: &Value) -> Result<(PathBuf, &'static str), String> {
    if let Some(path) = settings["daemon"]["binaryPath"]
        .as_str()
        .filter(|p| !p.is_empty())
    {
        if executable(Path::new(path)) {
            return Ok((path.into(), "override"));
        }
        return Err("The custom rclone executable is unavailable.".into());
    }
    if let Some((_, path)) = installed(&root()?)?.into_iter().next() {
        return Ok((path, "managed"));
    }
    let path = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .map(|dir| dir.join(EXE))
        .find(|p| executable(p))
        .ok_or("The rclone executable could not be found.")?;
    Ok((path, "path"))
}

pub(crate) async fn ensure(settings: &Value) -> Result<(PathBuf, &'static str), String> {
    if settings["daemon"]["binaryPath"] != "" {
        return resolve(settings);
    }
    let mut copies = installed(&root()?)?.into_iter();
    if let Some((_, path)) = copies.next() {
        for (_, old) in copies {
            if fs::remove_file(&old).is_ok() {
                let _ = fs::remove_dir(old.parent().unwrap());
            }
        }
        return Ok((path, "managed"));
    }
    if let Err(error) = update().await {
        return resolve(settings).map_err(|_| error);
    }
    if profile::load()?["daemon"] != settings["daemon"] {
        return Err("Daemon settings changed. Restart rclone to apply them.".into());
    }
    resolve(settings)
}

fn manifest(data: &Value, target: &str) -> Result<(String, String, String), String> {
    let tag = data["tag_name"]
        .as_str()
        .filter(|s| stable(s).is_some())
        .ok_or(INVALID_RELEASE)?;
    if data["prerelease"] != false || data["draft"] != false {
        return Err(INVALID_RELEASE.into());
    }
    let base = format!("rclone-{tag}-{target}");
    let zip = format!("{base}.zip");
    let digest = data["assets"]
        .as_array()
        .and_then(|a| a.iter().find(|v| v["name"] == zip))
        .and_then(|v| v["digest"].as_str())
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| {
            d.len() == 64
                && d.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
        .ok_or_else(|| format!("Missing SHA-256 for {zip}."))?;
    Ok((tag.into(), base, digest.into()))
}

pub async fn update() -> Result<Value, String> {
    let _guard = INSTALL.lock().await;
    let settings = profile::load()?;
    if argument("--rclone-endpoint").is_some()
        || settings["daemon"]["endpoint"] != ""
        || settings["daemon"]["binaryPath"] != ""
    {
        return Err(MANAGED_ONLY.into());
    }
    install(&root()?).await
}

async fn install(directory: &Path) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .user_agent("LudyRudy")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let release = client
        .get(RELEASE)
        .timeout(RELEASE_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !release.status().is_success() {
        return Err(format!(
            "Could not fetch the rclone release ({}).",
            release.status()
        ));
    }
    let data = release.json::<Value>().await.map_err(|_| INVALID_RELEASE)?;
    let (tag, base, digest) = manifest(&data, target()?.1)?;
    if let Some((local, _)) = installed(directory)?.first()
        && stable(local) >= stable(&tag)
    {
        return Ok(json!({"state":"current","version":local}));
    }
    let dir = directory.join(&tag);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let temp = tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(&dir)
        .map_err(|e| e.to_string())?;
    let zip = format!("{base}.zip");
    let mut reply = client
        .get(format!("https://downloads.rclone.org/{tag}/{zip}"))
        .timeout(DOWNLOAD_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !reply.status().is_success() {
        return Err(format!("Could not download rclone ({}).", reply.status()));
    }
    let mut archive = tokio::fs::File::create(temp.path().join(&zip))
        .await
        .map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    while let Some(chunk) = reply.chunk().await.map_err(|e| e.to_string())? {
        hash.update(&chunk);
        archive.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    archive.flush().await.map_err(|e| e.to_string())?;
    drop(archive);
    if format!("{:x}", hash.finalize()) != digest {
        return Err("rclone download failed SHA-256 verification.".into());
    }
    let member = format!("{base}/{EXE}");
    #[cfg(windows)]
    let mut extract = {
        let system =
            PathBuf::from(env::var_os("SystemRoot").ok_or("Missing Windows system directory.")?);
        let mut cmd = command(system.join("System32/tar.exe"));
        cmd.args(["-xf", &zip, "--strip-components", "1", &member]);
        cmd
    };
    #[cfg(unix)]
    let mut extract = {
        let mut cmd = command("/usr/bin/unzip");
        cmd.args(["-j", &zip, &member]);
        cmd
    };
    let result = timeout(EXTRACT_TIMEOUT, extract.current_dir(temp.path()).output()).await;
    if !matches!(result,Ok(Ok(out)) if out.status.success()) {
        return Err("Could not extract rclone.".into());
    }
    let staged = temp.path().join(EXE);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        const EXECUTABLE_MODE: u32 = 0o755;
        fs::set_permissions(&staged, fs::Permissions::from_mode(EXECUTABLE_MODE))
            .map_err(|e| e.to_string())?;
    }
    if crate::prereqs::local_version(&staged).await.as_ref() != Some(&tag) {
        return Err("The downloaded rclone did not report the expected version.".into());
    }
    fs::rename(staged, dir.join(EXE)).map_err(|e| e.to_string())?;
    Ok(json!({"state":"installed","version":tag}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "downloads and verifies the official stable release in a temporary directory"]
    async fn install_stable_release() -> Result<(), String> {
        let profile = tempfile::tempdir().map_err(|e| e.to_string())?;
        let directory = profile.path().join("rclone").join(target()?.0);
        let first = install(&directory).await?;
        assert_eq!(first["state"], "installed");
        let copies = installed(&directory)?;
        assert_eq!(copies.len(), 1);
        assert_eq!(copies[0].0, first["version"]);
        let check = install(&directory).await?;
        assert_eq!(check["state"], "current");
        assert_eq!(check["version"], first["version"]);
        eprintln!(
            "Verified {} and confirmed the installed executable was reused.",
            copies[0].0
        );
        Ok(())
    }
    #[test]
    fn release_requires_stable_tag_target_and_digest() {
        let mut release = json!({"tag_name":"v1.76.1","draft":false,"prerelease":false,
            "assets":[{"name":"rclone-v1.76.1-windows-amd64.zip","digest":format!("sha256:{}","a".repeat(64))}]});
        assert!(manifest(&release, "windows-amd64").is_ok());
        assert!(manifest(&release, "linux-amd64").is_err());
        release["assets"][0]["digest"] = json!("sha256:abc");
        assert!(manifest(&release, "windows-amd64").is_err());
        for tag in ["1.77.0", "v1.00.0", "v1.2.3-rc", "v1.2.3/../bad"] {
            assert!(stable(tag).is_none())
        }
        assert!(stable("v1.10.0") > stable("v1.9.9"));
    }
}
