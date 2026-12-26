//! rclone authorize owns the loopback callback and validates OAuth state.
use crate::{installer, profile, rc::Client};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader},
    task::JoinHandle,
    time::{sleep, timeout},
};
use uuid::Uuid;

const AUTH_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const TOKEN_TTL: Duration = Duration::from_secs(10 * 60);
const LINE_LIMIT: usize = 64 * 1024;
const TOKEN_START: &str = "Paste the following into your remote machine --->";
const NO_TOKEN: &str = "rclone authorization did not return a token.";
const INVALID: &str = "Invalid OAuth provider.";
const TEMPLATE: &str = include_str!("auth/callback.html");
static URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)go to the following link:\s+(http://127\.0\.0\.1:([0-9]+)/auth\?state=[a-z0-9_-]+)\s*$").unwrap()
});
static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> = LazyLock::new(Default::default);

struct Session {
    client: Client,
    binding: [u8; 32],
    view: Value,
    token: Option<String>,
    task: JoinHandle<()>,
}

fn binding(config: &Value) -> [u8; 32] {
    Sha256::digest(config.to_string()).into()
}
fn valid(value: &str, space: bool) -> bool {
    value.starts_with(|c: char| c.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || (space && b == b' '))
}
fn link(line: &str) -> Option<&str> {
    let captures = URL.captures(line)?;
    captures[2].parse::<u16>().ok().filter(|n| *n != 0)?;
    Some(captures.get(1)?.as_str())
}

fn provider_name(provider: &str) -> &str {
    match provider {
        "drive" => "Google Drive",
        "onedrive" => "OneDrive",
        "dropbox" => "Dropbox",
        "box" => "Box",
        "google photos" | "googlephotos" => "Google Photos",
        "google cloud storage" | "googlecloudstorage" => "Google Cloud Storage",
        "pcloud" => "pCloud",
        "yandex" => "Yandex Disk",
        "zoho" => "Zoho WorkDrive",
        "mailru" => "Mail.ru Cloud",
        "koofr" => "Koofr",
        "hidrive" => "HiDrive",
        "sharefile" => "Citrix ShareFile",
        "putio" => "put.io",
        "premiumizeme" => "Premiumize",
        "jottacloud" => "Jottacloud",
        "sugarsync" => "SugarSync",
        other => other,
    }
}

async fn inspect(source: impl AsyncRead + Unpin, id: &str, stdout: bool) -> Option<String> {
    let mut reader = BufReader::new(source);
    let mut token = None;
    let mut accepting = false;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = (&mut reader)
            .take((LINE_LIMIT + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .ok()?;
        if n == 0 {
            break;
        }
        if n > LINE_LIMIT {
            return None;
        }
        let text = std::str::from_utf8(&line)
            .ok()?
            .trim_end_matches(['\r', '\n']);
        if let Some(url) = link(text)
            && let Some(session) = SESSIONS.lock().unwrap().get_mut(id)
        {
            session.view["state"] = json!("awaiting");
            session.view["url"] = json!(url);
        }
        if accepting {
            let data: Value = serde_json::from_str(text).ok()?;
            if data["access_token"].is_string() {
                token = Some(text.to_owned());
            }
        }
        accepting = stdout && text == TOKEN_START;
    }
    token
}

async fn authorize(mut child: tokio::process::Child, id: String, dir: tempfile::TempDir) {
    let out = child.stdout.take().unwrap();
    let err = child.stderr.take().unwrap();
    let result = timeout(AUTH_TIMEOUT, async {
        let (exit, token, _) = tokio::join!(
            child.wait(),
            inspect(out, &id, true),
            inspect(err, &id, false)
        );
        if exit.is_ok_and(|s| s.success()) {
            token.ok_or(NO_TOKEN)
        } else {
            Err(NO_TOKEN)
        }
    })
    .await;
    let result = match result {
        Ok(result) => result,
        Err(_) => {
            let _ = child.kill().await;
            Err("rclone authorization timed out.")
        }
    };
    drop(dir);
    if let Some(session) = SESSIONS.lock().unwrap().get_mut(&id) {
        session.view["url"] = Value::Null;
        match result {
            Ok(token) => {
                session.token = Some(token);
                session.view["state"] = json!("completed");
            }
            Err(error) => {
                session.view["error"] = json!(error);
                session.view["state"] = json!("failed");
            }
        }
    }
    sleep(TOKEN_TTL).await;
    SESSIONS.lock().unwrap().remove(&id);
}

pub fn start(client: &Client, config: &Value) -> Result<Value, String> {
    let provider = config["provider"]
        .as_str()
        .filter(|s| valid(s, true))
        .ok_or(INVALID)?;
    let prefix = config["prefix"]
        .as_str()
        .filter(|s| valid(s, false))
        .ok_or(INVALID)?
        .to_ascii_uppercase()
        .replace('-', "_");
    let (binary, _) = installer::resolve(&profile::load()?)?;
    let mut sessions = SESSIONS.lock().unwrap();
    if sessions
        .values()
        .any(|s| matches!(s.view["state"].as_str(), Some("starting" | "awaiting")))
    {
        return Err("An authorization is already in progress.".into());
    }
    let mut cmd = profile::command(binary);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("RCLONE_")
        {
            cmd.env_remove(key);
        }
    }
    for (key, value) in config["values"].as_object().ok_or(INVALID)? {
        if !valid(key, false) {
            return Err(INVALID.into());
        }
        let text = value.as_str().ok_or(INVALID)?;
        if !text.is_empty() {
            cmd.env(
                format!("RCLONE_{prefix}_{}", key.to_ascii_uppercase()),
                text,
            );
        }
    }
    let dir = tempfile::Builder::new()
        .prefix("ludyrudy-oauth-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    let path = dir.path().join("callback.html");
    profile::write_atomic(
        &path,
        TEMPLATE
            .replace("__PROVIDER__", provider_name(provider))
            .as_bytes(),
    )?;
    let child = cmd
        .args([
            "authorize",
            provider,
            "--auth-no-open-browser",
            "--config",
            "",
            "--log-level",
            "INFO",
            "--template",
        ])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not run rclone authorization.")?;
    let id = Uuid::new_v4().to_string();
    let view = json!({"id":id,"provider":provider,"state":"starting","url":null,"error":null});
    let task = tokio::spawn(authorize(child, id.clone(), dir));
    sessions.insert(
        id,
        Session {
            client: client.clone(),
            binding: binding(config),
            token: None,
            task,
            view: view.clone(),
        },
    );
    Ok(view)
}

pub fn status(id: &str) -> Value {
    SESSIONS
        .lock()
        .unwrap()
        .get(id)
        .map(|s| s.view.clone())
        .unwrap_or_default()
}

pub(crate) fn token(id: &str, client: &Client, config: &Value) -> Result<String, String> {
    let sessions = SESSIONS.lock().unwrap();
    let session = sessions
        .get(id)
        .filter(|s| s.token.is_some())
        .ok_or("Authorization is incomplete or expired.")?;
    if !session.client.same_session(client) || session.binding != binding(config) {
        return Err("Authorization settings changed. Authorize again before saving.".into());
    }
    Ok(session.token.clone().unwrap())
}

pub async fn cancel(id: &str) {
    let session = SESSIONS.lock().unwrap().remove(id);
    if let Some(session) = session {
        session.task.abort();
        let _ = session.task.await;
    }
}

pub async fn stop() {
    let ids: Vec<_> = SESSIONS.lock().unwrap().keys().cloned().collect();
    for id in ids {
        cancel(&id).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn accepts_tokens_only_from_marked_stdout() {
        let input = format!("{TOKEN_START}\n{}\n", json!({"access_token":"ok"}));
        assert!(inspect(input.as_bytes(), "", true).await.is_some());
        assert!(inspect(input.as_bytes(), "", false).await.is_none());
        assert!(
            inspect(br#"{"access_token":"unexpected"}"#.as_slice(), "", true)
                .await
                .is_none()
        );
    }
    #[test]
    fn callback_targets_are_loopback_only() {
        for (url, allowed) in [
            ("http://127.0.0.1:123/auth?state=test", true),
            ("http://127.0.0.1:123/auth?state=test&extra=1", false),
            ("http://127.0.0.1:123@host/auth?state=test", false),
            ("http://127.0.0.1:65536/auth?state=test", false),
        ] {
            assert_eq!(
                link(&format!("Go to the following link: {url}")).is_some(),
                allowed
            )
        }
        assert!(!valid("{{.Name}}", true));
        assert!(TEMPLATE.contains("{{ if .OK }}"));
    }
}
