//! Local rclone and mount backend detection, independent of the remote daemon host.
use crate::{installer, profile, rc::Client};
use serde_json::{Value, json};
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::time::timeout;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const INVALID_BINARY: &str = "The custom path does not point to an executable rclone binary.";
/// Named as in Node's `process.platform`.
pub const PLATFORM: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "darwin"
} else {
    "linux"
};

fn version_line(output: &str) -> Option<String> {
    let version = output
        .lines()
        .find_map(|line| line.strip_prefix("rclone v"))?;
    let number = version.split_whitespace().next()?;
    if !number
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
    {
        return None;
    }
    Some(format!("v{number}"))
}

pub(crate) async fn local_version(binary: &Path) -> Option<String> {
    let mut command = profile::command(binary);
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("RCLONE_")
        {
            command.env_remove(key);
        }
    }
    let result = timeout(
        PROBE_TIMEOUT,
        command
            .arg("version")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !result.status.success() {
        return None;
    }
    version_line(&String::from_utf8_lossy(&result.stdout))
}

pub async fn validate(settings: &Value, patch: &Value) -> Result<(), String> {
    let mut next = settings.clone();
    for (name, value) in patch.as_object().ok_or("Expected daemon settings.")? {
        let entry = next["daemon"]
            .get_mut(name)
            .ok_or("Unknown daemon setting.")?;
        if !(entry.is_boolean() && value.is_boolean() || entry.is_string() && value.is_string()) {
            return Err("Invalid daemon setting type.".into());
        }
        *entry = value.clone();
    }
    let config = &next["daemon"];
    if let Some(endpoint) = config["endpoint"].as_str().filter(|s| !s.is_empty()) {
        Client::new(endpoint, None)?;
    }
    for key in ["binaryPath", "configPath", "defaultCacheDir"] {
        let path = config[key].as_str().ok_or("Use an absolute path.")?;
        if !path.is_empty() && (!Path::new(path).is_absolute() || path.contains('\0')) {
            return Err("Use an absolute path.".into());
        }
    }
    if patch["binaryPath"].as_str().is_some_and(|p| !p.is_empty()) {
        let (path, _) = installer::resolve(&next).map_err(|_| INVALID_BINARY)?;
        if local_version(&path).await.is_none() {
            return Err(INVALID_BINARY.into());
        }
    }
    Ok(())
}

fn backend(platform: &str, paths: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Value {
    match platform {
        "win32" => {
            let found = paths.iter().any(|root| {
                let bin = root.join("WinFsp").join("bin");
                exists(&bin)
                    || ["winfsp-x64.dll", "winfsp-a64.dll", "winfsp-x86.dll"]
                        .iter()
                        .any(|file| exists(&bin.join(file)))
            });
            json!({"available":found,"name":"WinFsp","details":if found{"Detected WinFsp."}else{"WinFsp was not found."},"installUrl":"https://winfsp.dev/"})
        }
        "darwin" => {
            let fuse_t = [
                "/Library/Application Support/fuse-t",
                "/Library/Frameworks/fuse_t.framework",
                "/usr/local/bin/go-nfsv4",
                "/opt/homebrew/bin/go-nfsv4",
            ]
            .iter()
            .any(|path| exists(Path::new(path)));
            let mac_fuse = [
                "/Library/Filesystems/macfuse.fs",
                "/Library/Filesystems/osxfuse.fs",
            ]
            .iter()
            .any(|path| exists(Path::new(path)));
            let details = match (fuse_t, mac_fuse) {
                (true, true) => "Detected FUSE-T and macFUSE.",
                (true, false) => "Detected FUSE-T.",
                (false, true) => "Detected macFUSE.",
                (false, false) => "FUSE-T is available without a kernel extension.",
            };
            let prefer_t = fuse_t || !mac_fuse;
            json!({"available":fuse_t||mac_fuse,"name":if prefer_t{"FUSE-T"}else{"macFUSE"},"details":details,
                "installUrl":if prefer_t{"https://www.fuse-t.org/"}else{"https://macfuse.io/"}})
        }
        "linux" => {
            let device = exists(Path::new("/dev/fuse"));
            let helper = paths.iter().any(|dir| {
                ["fusermount3", "fusermount"]
                    .iter()
                    .any(|file| exists(&dir.join(file)))
            });
            let device_info = if device {
                "/dev/fuse detected"
            } else {
                "/dev/fuse missing"
            };
            let helper_info = if helper {
                "FUSE mount helper detected"
            } else {
                "fusermount3/fusermount missing"
            };
            json!({"available":device&&helper,"name":"FUSE","details":format!("{device_info}, {helper_info}."),
                "installUrl":"https://rclone.org/commands/rclone_mount/"})
        }
        _ => {
            json!({"available":false,"name":"FUSE","details":"Unsupported platform","installUrl":""})
        }
    }
}

pub async fn status(settings: &Value) -> Value {
    let paths: Vec<_> = match PLATFORM {
        "win32" => ["ProgramFiles(x86)", "ProgramFiles"]
            .into_iter()
            .filter_map(env::var_os)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .collect(),
        "linux" => env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .collect(),
        _ => Vec::new(),
    };
    let mount = backend(PLATFORM, &paths, Path::exists);
    let binary = installer::resolve(settings).ok().map(|(path, _)| path);
    let version = match &binary {
        Some(path) => local_version(path).await,
        None => None,
    };
    json!({"platform":PLATFORM,"rcloneInstalled":binary.is_some(),"rcloneVersion":version,"rclonePath":binary,"mountBackend":mount})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_each_mount_backend() {
        let roots = [PathBuf::from("Programs")];
        let dll = roots[0].join("WinFsp").join("bin").join("winfsp-a64.dll");
        assert_eq!(backend("win32", &roots, |p| p == dll)["available"], true);
        assert_eq!(backend("win32", &roots, |_| false)["available"], false);
        assert_eq!(
            backend("darwin", &[], |p| p.ends_with("osxfuse.fs"))["name"],
            "macFUSE"
        );
        assert_eq!(
            backend("darwin", &[], |_| true)["details"],
            "Detected FUSE-T and macFUSE."
        );
        for helper in ["fusermount", "fusermount3"] {
            for (device, binary) in [(true, true), (true, false), (false, true)] {
                let result = backend("linux", &roots, |p| {
                    device && p == Path::new("/dev/fuse") || binary && p.ends_with(helper)
                });
                assert_eq!(result["available"], device && binary);
            }
        }
    }

    #[test]
    fn parses_only_rclone_version_output() {
        assert_eq!(
            version_line("rclone v1.76.1\r\n- os/arch: amd64").as_deref(),
            Some("v1.76.1")
        );
        assert_eq!(
            version_line("rclone v1.76.1-beta.1"),
            Some("v1.76.1-beta.1".into())
        );
        assert!(version_line("another tool v1.76.1").is_none());
    }

    #[tokio::test]
    async fn rejects_invalid_merged_settings_before_persisting() {
        let mut settings = profile::defaults();
        for endpoint in [
            "https://user@example.org",
            "https://example.org/?key=private",
            "https://example.org/#private",
            "file:///config",
        ] {
            let error = validate(&settings, &json!({"endpoint":endpoint}))
                .await
                .unwrap_err();
            assert!(!error.contains("private"))
        }
        validate(&settings, &json!({"endpoint":"https://example.org/rc/"}))
            .await
            .unwrap();
        for patch in [
            json!({"configPath":"../config"}),
            json!({"defaultCacheDir":"relative"}),
            json!({"binaryPath":"rclone"}),
            json!({"configPath":"bad\u{0}path"}),
            json!({"autoStart":"yes"}),
            json!({"other":false}),
        ] {
            assert!(validate(&settings, &patch).await.is_err());
        }
        let dir = tempfile::tempdir().unwrap();
        let invalid = dir.path().join("missing");
        assert_eq!(
            validate(&settings, &json!({"binaryPath":invalid}))
                .await
                .unwrap_err(),
            INVALID_BINARY
        );
        settings["daemon"]["configPath"] = json!("relative");
        assert!(
            validate(&settings, &json!({"autoStart":false}))
                .await
                .is_err()
        );
        validate(&settings, &json!({"configPath":""}))
            .await
            .unwrap();
    }
}
