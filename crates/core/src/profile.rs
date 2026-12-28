//! Profile paths and atomic persistence shared by daemon, jobs and preferences.
mod credentials;
mod encryption;
mod lease;
pub mod login;
mod settings;
mod views;
pub use encryption::set_password;
pub(crate) use encryption::{ConfigAccess, apply_password, encrypted, password};
pub(crate) use lease::{Lease, Orphan, canonical};
pub use settings::defaults;
pub use views::{ViewFile, ViewState, Viewport};

use serde_json::Value;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tokio::process::Command;

static PROFILE: OnceLock<PathBuf> = OnceLock::new();
const BROKEN: &str = "Could not read settings.json. Repair the file in the app data folder and restart LudyRudy to save changes.";
pub const AUTH_ENV: &str = "LUDYRUDY_RCLONE_AUTH";

pub(crate) fn argument(name: &str) -> Option<String> {
    let mut args = env::args_os()
        .skip(1)
        .map(|s| s.to_string_lossy().into_owned());
    while let Some(arg) = args.next() {
        if arg == name {
            return Some(
                args.next()
                    .filter(|s| !s.starts_with("--"))
                    .unwrap_or_default(),
            );
        }
        if let Some(value) = arg.strip_prefix(name).and_then(|s| s.strip_prefix('=')) {
            return Some(value.into());
        }
    }
    None
}

pub fn init_dir(path: PathBuf) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Expected an absolute profile directory.".into());
    }
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    PROFILE
        .set(path)
        .map_err(|_| "Profile directory already set.".into())
}

fn default_dir() -> Result<PathBuf, String> {
    if let Some(path) = argument("--user-data-dir") {
        if path.is_empty() {
            return Err("--user-data-dir requires a directory.".into());
        }
        return std::path::absolute(path).map_err(|e| e.to_string());
    }
    #[cfg(windows)]
    let base = env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = env::var_os("HOME").map(|p| PathBuf::from(p).join("Library/Application Support"));
    #[cfg(target_os = "linux")]
    let base = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")));
    let name = if cfg!(debug_assertions) {
        "ludyRudy Dev"
    } else {
        "ludyRudy"
    };
    Ok(base
        .filter(|p| p.is_absolute())
        .ok_or("Cannot locate user profile.")?
        .join(name))
}

pub fn dir() -> Result<PathBuf, String> {
    if let Some(path) = PROFILE.get() {
        return Ok(path.clone());
    }
    let path = default_dir()?;
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(PROFILE.get_or_init(|| path).clone())
}

pub(crate) fn command(exe: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0);
    cmd.kill_on_drop(true).env_remove(AUTH_ENV);
    cmd
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid storage path.")?)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

fn read_settings(path: &Path) -> Result<Value, String> {
    let Some(bytes) = read(path).map_err(|_| BROKEN)? else {
        return Ok(defaults());
    };
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| BROKEN)?;
    if !data.is_object() {
        return Err(BROKEN.into());
    }
    Ok(settings::normalize(&data))
}

pub fn load() -> Result<Value, String> {
    read_settings(&dir()?.join("settings.json"))
}

pub fn window_state() -> Option<Value> {
    let bytes = read(&dir().ok()?.join("window-state.json")).ok()??;
    serde_json::from_slice(&bytes).ok()
}
pub fn save_window_state(state: &Value) -> Result<(), String> {
    write_atomic(
        &dir()?.join("window-state.json"),
        &serde_json::to_vec(state).map_err(|e| e.to_string())?,
    )
}

pub fn save(settings: &Value) -> Result<(), String> {
    let path = dir()?.join("settings.json");
    read_settings(&path)?;
    if !settings.is_object() {
        return Err("Expected a settings object.".into());
    }
    write_atomic(
        &path,
        &serde_json::to_vec_pretty(&settings::normalize(settings)).map_err(|e| e.to_string())?,
    )
}

pub(crate) fn configured_path(
    settings: &Value,
    key: &str,
    fallback: &str,
) -> Result<PathBuf, String> {
    match settings["daemon"][key].as_str().filter(|s| !s.is_empty()) {
        Some(path) => Ok(PathBuf::from(path)),
        None => Ok(dir()?.join(fallback)),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    /// The PID of a child that has already been reaped.
    pub(crate) fn exited_pid() -> u32 {
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        child.wait().unwrap();
        child.id()
    }
    #[test]
    fn settings_protect_malformed_data() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("settings.json");
        assert_eq!(read_settings(&path).unwrap(), defaults());
        write_atomic(&path, b"[]").unwrap();
        assert_eq!(read_settings(&path).unwrap_err(), BROKEN);
        write_atomic(
            &path,
            br#"{"general":{"theme":"mocha","closeToTray":"yes"}}"#,
        )
        .unwrap();
        let settings = read_settings(&path).unwrap();
        assert_eq!(settings["general"]["theme"], "mocha");
        assert_eq!(settings["general"]["closeToTray"], false);
    }
}
