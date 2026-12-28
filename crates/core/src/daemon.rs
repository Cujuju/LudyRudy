use crate::{
    installer,
    log::Logs,
    profile::{self, AUTH_ENV, Lease, argument},
    rc::Client,
};
use serde_json::{Value, json};
use std::{env, path::Path, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    process::Child,
    sync::mpsc,
    time::{sleep, timeout},
};

const START_TIMEOUT: Duration = Duration::from_secs(if cfg!(windows) { 30 } else { 8 });
const RETRY: Duration = Duration::from_millis(100);
// rclone acknowledges core/quit before waiting 1.5 seconds to exit.
const QUIT_TIMEOUT: Duration = Duration::from_millis(3500);
const START_EXIT: &str = "The managed rclone process exited during startup.";
const CHANGED: &str = "The rclone daemon changed. Reopen this view and try again.";
const RC_CREDENTIAL_BYTES: usize = 32;
const CACHE_EXPIRE: &str = "2h";
// Go exits when a write to stdout or stderr finds a closed pipe.
// Reopening stderr as the log file makes that write fail harmlessly if the app dies.
const LOG_FILE: &str = if cfg!(unix) {
    "--log-file=/dev/stderr"
} else {
    "--log-file="
};

mod recover;
#[cfg(test)]
mod tests;

struct Managed {
    child: Child,
    _lease: Lease,
}

pub struct Daemon {
    pub client: Client,
    pub status: Value,
    logs: Logs,
    managed: Option<Managed>,
}

async fn session_id(client: &Client) -> Result<String, String> {
    Ok(client.call("job/list", json!({})).await?["executeId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Could not verify the rclone configuration and session.")?
        .to_owned())
}

async fn scope(client: &Client, session: String) -> Result<(String, String), String> {
    let paths = client.call("config/paths", json!({})).await?;
    if session_id(client).await? != session {
        return Err(CHANGED.into());
    }
    Ok((session, paths["config"].as_str().ok_or(CHANGED)?.into()))
}

pub async fn verify(client: &Client, status: &Value) -> Result<(), String> {
    let (session, path) = scope(client, session_id(client).await?).await?;
    if status["sessionId"] != session || status["configPath"].as_str().unwrap_or_default() != path {
        return Err(CHANGED.into());
    }
    Ok(())
}

fn host(os: &Value, attached: bool) -> Option<&str> {
    if !attached {
        return Some(crate::prereqs::PLATFORM);
    }
    match os.as_str()? {
        "windows" => Some("win32"),
        platform
            if platform.starts_with(|c: char| c.is_ascii_lowercase())
                && platform
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) =>
        {
            Some(platform)
        }
        _ => None,
    }
}

fn config_identity(
    endpoint: &str,
    leased: Option<&Path>,
    reported: &str,
) -> Result<Option<String>, String> {
    if reported.is_empty() {
        return Ok(None);
    }
    let Some(leased) = leased else {
        return Ok(Some(format!("attached:{}", json!([endpoint, reported]))));
    };
    let path = if leased == Path::new(reported) {
        leased.to_owned()
    } else {
        profile::canonical(Path::new(reported))?
    };
    Ok(Some(format!("managed:{}", path.display())))
}

async fn observe(client: &Client, leased: Option<&Path>) -> Result<Value, String> {
    let attached = leased.is_none();
    let before = session_id(client).await?;
    let (version, pid, types) = tokio::join!(
        client.call("core/version", json!({})),
        client.call("core/pid", json!({})),
        client.call("mount/types", json!({}))
    );
    let version = version?;
    let (session, path) = scope(client, before).await?;
    let endpoint = client.endpoint();
    let config_id = config_identity(endpoint, leased, &path)?;
    let version_text = version["version"].as_str().filter(|s| {
        s.starts_with('v')
            && s.len() > 1
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
    });
    Ok(
        json!({"state":"running","endpoint":endpoint,"pid":pid.unwrap_or_default()["pid"],
        "version":version_text,"binaryPath":null,"binarySource":"missing","configPath":(!path.is_empty()).then_some(path),
        "configId":config_id,"sessionId":session,"configEncrypted":null,"attached":attached,
        "mode":if attached{"attached"}else{"managed"},"hostPlatform":host(&version["os"],attached),
        "mountTypes":types.unwrap_or_default()["mountTypes"],"error":null}),
    )
}

fn credential() -> String {
    let bytes = rand::random::<[u8; RC_CREDENTIAL_BYTES]>();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn ready(
    mut rx: mpsc::Receiver<String>,
    auth: String,
    rate: &str,
    lease: &mut Lease,
) -> Result<(Client, Value), String> {
    let endpoint = rx.recv().await.ok_or(START_EXIT)?;
    lease.remote_control(&endpoint, &auth)?;
    let client = Client::new(&endpoint, Some(&auth))?;
    while client.call("core/version", json!({})).await.is_err() {
        sleep(RETRY).await
    }
    client.call("config/listremotes", json!({})).await?;
    if rate != "off" {
        client.call("core/bwlimit", json!({"rate":rate})).await?;
    }
    let status = observe(&client, Some(&lease.path)).await?;
    Ok((client, status))
}

pub(crate) const LOCKED: &str = "The rclone config requires its encryption password.";
impl Daemon {
    pub async fn start() -> Result<Self, String> {
        let settings = profile::load()?;
        let daemon = &settings["daemon"];
        let explicit = argument("--rclone-endpoint");
        let saved = daemon["endpoint"].as_str().filter(|s| !s.is_empty());
        if let Some(endpoint) = explicit.as_deref().or(saved) {
            let auth = env::var(AUTH_ENV)
                .ok()
                .or_else(|| argument("--rclone-auth"));
            if auth.is_some() && explicit.is_none() {
                return Err(
                    "Attached rclone credentials require an explicit --rclone-endpoint.".into(),
                );
            }
            return Self::connect(endpoint, auth.as_deref()).await;
        }
        let (binary, source) = installer::ensure(&settings).await?;
        let cache = profile::configured_path(&settings, "defaultCacheDir", "cache")?;
        let config = profile::configured_path(&settings, "configPath", "rclone.conf")?;
        let recovered = recover::recover(&config).await?;
        let mut lease = Lease::acquire(&config, "daemon").await?;
        std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        let encrypted = profile::encrypted(&lease.path)?;
        let password = if encrypted {
            profile::password(&lease.path)?
                .filter(|s| !s.is_empty())
                .ok_or(LOCKED)?
        } else {
            String::new()
        };
        let user = credential();
        let pass = credential();
        let auth = format!("{user}:{pass}");
        let mut child = profile::command(&binary)
            .args(["rcd", "--rc-addr", "127.0.0.1:0", "--config"])
            .arg(&lease.path)
            .arg("--cache-dir")
            .arg(&cache)
            .args([
                LOG_FILE,
                "--log-systemd=false",
                "--syslog=false",
                "--use-json-log",
                "--log-level",
                "INFO",
                "--ask-password=false",
                "--rc-no-auth=false",
                "--fs-cache-expire-duration",
                CACHE_EXPIRE,
            ])
            .env("RCLONE_RC_USER", &user)
            .env("RCLONE_RC_PASS", &pass)
            .env("RCLONE_CONFIG_PASS", &password)
            .env_remove("RCLONE_PASSWORD_COMMAND")
            // Rotation would try to rename the log device.
            .env_remove("RCLONE_LOG_FILE_MAX_SIZE")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|_| "Could not run the rclone process.")?;
        let pid = child.id().ok_or(START_EXIT)?;
        if let Err(error) = lease.child(pid) {
            let _ = child.kill().await;
            return Err(error);
        }
        let logs = Logs::default();
        let secrets = Arc::new(vec![user, pass, password]);
        let (tx, rx) = mpsc::channel(1);
        let err = child.stderr.take().unwrap();
        let errors = logs.clone();
        tokio::spawn(async move { errors.stream(err, secrets, tx).await });
        let rate = daemon["bwLimit"].as_str().unwrap_or("off");
        let started = tokio::select! {
            _=child.wait()=>Err(START_EXIT.to_string()),
            result=timeout(START_TIMEOUT,ready(rx,auth,rate,&mut lease))=>result.unwrap_or_else(|_|Err("The managed rclone daemon did not become ready.".into()))
        };
        let (client, mut status) = match started {
            Ok(ready) => ready,
            Err(e) => {
                let _ = child.kill().await;
                return Err(e);
            }
        };
        status["pid"] = json!(pid);
        status["binaryPath"] = json!(binary);
        status["binarySource"] = json!(source);
        status["configEncrypted"] = json!(encrypted);
        if recovered {
            logs.app(
                "warn",
                "Stopped rclone left running after LudyRudy closed unexpectedly.",
            );
        }
        logs.app("info", "Started managed rclone.");
        Ok(Self {
            client,
            status,
            logs,
            managed: Some(Managed {
                child,
                _lease: lease,
            }),
        })
    }

    pub async fn connect(endpoint: &str, auth: Option<&str>) -> Result<Self, String> {
        let client = Client::new(endpoint, auth)?;
        let status = observe(&client, None).await?;
        let logs = Logs::default();
        logs.app("info", "Attached to rclone.");
        Ok(Self {
            client,
            status,
            logs,
            managed: None,
        })
    }

    pub fn logs(&self) -> Vec<Value> {
        self.logs.entries()
    }
    pub async fn verify(&self) -> Result<(), String> {
        verify(&self.client, &self.status).await
    }

    /// Refresh on inventory scope mismatch. Replace session-owned operations when this returns true.
    pub async fn refresh_attached(&mut self) -> Result<bool, String> {
        if self.status["attached"] != true {
            return Ok(false);
        }
        let current = observe(&self.client, None).await?;
        let changed = current["sessionId"] != self.status["sessionId"]
            || current["configId"] != self.status["configId"];
        if changed {
            self.status = current;
        }
        Ok(changed)
    }

    pub fn exited(&mut self) -> bool {
        let Some(process) = &mut self.managed else {
            return false;
        };
        if !matches!(process.child.try_wait(), Ok(Some(_))) {
            return false;
        }
        self.managed = None;
        self.status["state"] = json!("error");
        let error = "The managed rclone process exited unexpectedly.";
        self.status["error"] = json!(error);
        self.logs.app("error", error);
        true
    }

    pub async fn stop(&mut self) {
        if let Some(process) = &mut self.managed {
            if let Err(error) = self.client.call("mount/unmountall", json!({})).await {
                self.logs.app("warn", &error)
            }
            let _ = self.client.call("core/quit", json!({})).await;
            if !matches!(timeout(QUIT_TIMEOUT, process.child.wait()).await, Ok(Ok(_)))
                && process.child.kill().await.is_err()
            {
                self.logs.app("error", "The rclone process did not exit.");
                return;
            }
            self.managed = None;
        }
        self.status["state"] = json!("stopped");
        self.status["attached"] = json!(false);
        for field in [
            "pid",
            "version",
            "endpoint",
            "sessionId",
            "configId",
            "mountTypes",
        ] {
            self.status[field] = Value::Null
        }
    }
}
