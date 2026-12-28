mod orphan;
pub(crate) use orphan::Orphan;
use orphan::Session;

use super::write_atomic;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

const CONFLICT: &str = "Another process is using this rclone config.";
const MAX_SYMLINKS: usize = 40;
const IDENTITY_ATTEMPTS: usize = 3;
const RETRY: Duration = Duration::from_millis(100);
const HASH_LENGTH: usize = 16;

pub(crate) fn canonical(path: &Path) -> Result<PathBuf, String> {
    let mut candidate = std::path::absolute(path).map_err(|e| e.to_string())?;
    let mut suffix = Vec::new();
    let mut links = 0;
    loop {
        match fs::canonicalize(&candidate) {
            Ok(mut path) => {
                #[cfg(windows)]
                {
                    let native = path.to_string_lossy();
                    if let Some(unc) = native.strip_prefix(r"\\?\UNC\") {
                        path = PathBuf::from(format!(r"\\{unc}"))
                    } else if let Some(drive) = native.strip_prefix(r"\\?\") {
                        path = PathBuf::from(drive)
                    }
                }
                for name in suffix.into_iter().rev() {
                    path.push(name)
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
        if let Ok(link) = fs::read_link(&candidate) {
            links += 1;
            if links > MAX_SYMLINKS {
                return Err("Too many symbolic links in the rclone config path.".into());
            }
            candidate.pop();
            candidate.push(link);
        } else {
            suffix.push(
                candidate
                    .file_name()
                    .ok_or("Invalid config path.")?
                    .to_owned(),
            );
            candidate.pop();
        }
    }
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.trim().as_bytes()))[..HASH_LENGTH].into()
}

#[cfg(not(target_os = "linux"))]
async fn query(cmd: &str, args: &[&str]) -> Option<String> {
    const IDENTITY_TIMEOUT: Duration = Duration::from_secs(2);
    let out = tokio::time::timeout(IDENTITY_TIMEOUT, super::command(cmd).args(args).output())
        .await
        .ok()?
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(windows)]
async fn identity() -> Option<(String, String, String)> {
    let reg = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32/reg.exe");
    let reg = reg.to_str()?;
    let (machine, boot) = tokio::join!(
        query(
            reg,
            &[
                "query",
                r"HKLM\SOFTWARE\Microsoft\Cryptography",
                "/v",
                "MachineGuid"
            ]
        ),
        query(
            reg,
            &[
                "query",
                r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters",
                "/v",
                "BootId"
            ]
        )
    );
    let machine = machine?.split_once("REG_SZ")?.1.trim().to_string();
    let boot = boot?.split_once("REG_DWORD")?.1.trim().to_string();
    let id = if let Some(hex) = boot.strip_prefix("0x") {
        u64::from_str_radix(hex, 16).ok()?
    } else {
        boot.parse().ok()?
    };
    Some((machine, id.to_string(), "win32:host".into()))
}

#[cfg(target_os = "macos")]
async fn identity() -> Option<(String, String, String)> {
    let out = query("/usr/sbin/ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"]).await?;
    let uuid = out
        .lines()
        .find(|s| s.contains("\"IOPlatformUUID\""))?
        .split_once('=')?
        .1
        .trim()
        .trim_matches('"');
    Some((
        uuid.into(),
        query("/usr/sbin/sysctl", &["-n", "kern.bootsessionuuid"]).await?,
        "darwin:host".into(),
    ))
}
#[cfg(target_os = "linux")]
async fn identity() -> Option<(String, String, String)> {
    let machine = fs::read_to_string("/etc/machine-id")
        .or_else(|_| fs::read_to_string("/var/lib/dbus/machine-id"))
        .ok()?;
    Some((
        machine,
        fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?,
        fs::read_link("/proc/self/ns/pid").ok()?.to_str()?.into(),
    ))
}

#[cfg(windows)]
fn dead(pid: u32) -> bool {
    use windows::Win32::{Foundation::*, System::Threading::*};
    unsafe {
        match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(handle) => {
                let result = WaitForSingleObject(handle, 0);
                let _ = CloseHandle(handle);
                result == WAIT_OBJECT_0
            }
            Err(e) => e.code() == ERROR_INVALID_PARAMETER.to_hresult(),
        }
    }
}
#[cfg(unix)]
fn dead(pid: u32) -> bool {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const ESRCH: i32 = 3;
    pid <= i32::MAX as u32
        && unsafe { kill(pid as i32, 0) } != 0
        && std::io::Error::last_os_error().raw_os_error() == Some(ESRCH)
}

fn pid(value: &Value) -> Option<u32> {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|pid| *pid > 0)
}
fn dead_pid(value: &Value) -> bool {
    pid(value).is_some_and(dead)
}

fn stale(current: &Value, old: &Value) -> bool {
    old["token"].is_string()
        && current["machine"] == old["machine"]
        && ((old["boot"].is_string() && old["boot"] != current["boot"])
            || (current["pidNamespace"] == old["pidNamespace"]
                && dead_pid(&old["pid"])
                && (old["childPid"].is_null() || dead_pid(&old["childPid"]))))
}

async fn new_record(owner: &str) -> Result<Value, String> {
    for attempt in 0..IDENTITY_ATTEMPTS {
        if attempt > 0 {
            tokio::time::sleep(RETRY).await
        }
        if let Some((machine, boot, namespace)) = identity().await
            && !machine.trim().is_empty()
            && !boot.trim().is_empty()
        {
            return Ok(
                json!({"machine":hash(&machine),"boot":hash(&boot),"pidNamespace":hash(&namespace),
                "owner":owner,"pid":std::process::id(),"childPid":null,"token":uuid::Uuid::new_v4().to_string()}),
            );
        }
    }
    Err("Could not verify the local machine and boot identity for the rclone config lock. Try again.".into())
}

fn lock_path(config: &Path) -> PathBuf {
    let mut lock = config.as_os_str().to_owned();
    lock.push(".ludyrudy.lock");
    PathBuf::from(lock)
}

pub(crate) struct Lease {
    pub path: PathBuf,
    lock: PathBuf,
    record: Value,
    session: Option<Session>,
}
impl Lease {
    pub async fn acquire(path: &Path, owner: &str) -> Result<Self, String> {
        Self::publish(path, new_record(owner).await?)
    }

    fn publish(path: &Path, record: Value) -> Result<Self, String> {
        let path = canonical(path)?;
        let parent = path.parent().ok_or("Invalid config path.")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let lock = lock_path(&path);
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut file, &record).map_err(|e| e.to_string())?;
        if let Err(e) = fs::hard_link(file.path(), &lock) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(e.to_string());
            }
            let stale_bytes = fs::read(&lock).map_err(|_| CONFLICT)?;
            let old = serde_json::from_slice(&stale_bytes).map_err(|_| CONFLICT)?;
            if !stale(&record, &old) {
                return Err(CONFLICT.into());
            }
            // Exclude concurrent reclaimers before comparing and replacing the old record.
            let reclaim = PathBuf::from(format!("{}.reclaim", lock.display()));
            fs::create_dir_all(&reclaim).map_err(|_| CONFLICT)?;
            let marker = tempfile::NamedTempFile::new_in(&reclaim).map_err(|_| CONFLICT)?;
            if fs::read_dir(&reclaim).map_err(|_| CONFLICT)?.count() != 1
                || fs::read(&lock).ok() != Some(stale_bytes)
            {
                return Err(CONFLICT.into());
            }
            fs::remove_file(&lock).map_err(|_| CONFLICT)?;
            fs::hard_link(file.path(), &lock).map_err(|_| CONFLICT)?;
            drop(marker);
            let _ = fs::remove_dir(reclaim);
        }
        Ok(Self {
            path,
            lock,
            record,
            session: None,
        })
    }
    fn owns(&self) -> bool {
        fs::read(&self.lock)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .is_some_and(|v| v["token"] == self.record["token"])
    }
    pub fn child(&mut self, pid: u32) -> Result<(), String> {
        if !self.owns() {
            return Err(CONFLICT.into());
        }
        self.record["childPid"] = json!(pid);
        write_atomic(&self.lock, self.record.to_string().as_bytes())
    }
    /// Keep session credentials in the app profile. The config folder may be shared.
    pub fn remote_control(&mut self, endpoint: &str, auth: &str) -> Result<(), String> {
        let token = self.record["token"].as_str().unwrap_or_default();
        self.session = Some(Session::save(
            &super::dir()?,
            &self.path,
            token,
            endpoint,
            auth,
        )?);
        Ok(())
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if self.owns() {
            let _ = fs::remove_file(&self.lock);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excludes_other_owners_and_keeps_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("conf");
        let record = json!({"token":"owner","pid":std::process::id()});
        let lease = Lease::publish(&path, record.clone()).unwrap();
        assert!(Lease::publish(&path, record).is_err());
        let lock = lease.lock.clone();
        fs::write(&lock, br#"{"token":"other"}"#).unwrap();
        drop(lease);
        assert!(lock.exists());
    }
}
