//! Treat daemon output as untrusted. Only structured, bounded and sanitized messages reach the UI.
use chrono::{DateTime, Utc};
mod sanitize;
use sanitize::sanitize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};

const MAX_LINE: usize = 64 * 1024;
const MAX_MESSAGE: usize = 500;
const CAPACITY: usize = 200;
const MASK: &str = "[redacted]";

pub fn redact(message: &str) -> String {
    sanitize(message, &[])
}

/// Entries can share a timestamp and text, so views tell them apart by an ID unique to this process.
pub(crate) fn next_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone, Default)]
pub(crate) struct Logs(Arc<Mutex<VecDeque<Value>>>);
impl Logs {
    fn push(&self, mut entry: Value) {
        let mut entries = self.0.lock().unwrap();
        entry["id"] = json!(next_id());
        entries.push_front(entry);
        entries.truncate(CAPACITY);
    }
    pub fn entries(&self) -> Vec<Value> {
        self.0.lock().unwrap().iter().cloned().collect()
    }
    pub fn app(&self, level: &str, message: &str) {
        self.push(json!({"ts":Utc::now().to_rfc3339(),"level":level,"source":"app","message":redact(message)}));
    }
    fn record(&self, raw: &Value, msg: &str, secrets: &[String]) {
        let level = match raw["level"].as_str().unwrap_or_default() {
            "error" | "critical" | "fatal" | "alert" | "emergency" => "error",
            "warning" | "warn" => "warn",
            _ => "info",
        };
        let ts = raw["time"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(Utc::now);
        let lower = msg.to_lowercase();
        let message = if lower.contains("serving remote control on ") {
            "Listening for remote control requests.".into()
        } else if lower.contains("config file ") && lower.contains("not found") {
            "The config file does not exist yet.".into()
        } else if lower.contains("unable to read obscured password")
            || ["configuration", "config file", "rclone.conf"]
                .iter()
                .any(|name| {
                    lower.contains(&format!("failed to decrypt {name}"))
                        || lower.contains(&format!("unable to decrypt {name}"))
                })
        {
            "Could not decrypt rclone configuration.".into()
        } else if lower.contains("address already in use") {
            "The remote control port is already in use.".into()
        } else if let Some(name) = raw["object"]
            .as_str()
            .filter(|s| !s.is_empty() && !msg.contains(s))
        {
            sanitize(&format!("{name}: {msg}"), secrets)
        } else {
            sanitize(msg, secrets)
        };
        self.push(json!({"ts":ts.to_rfc3339(),"level":level,"source":"rclone","message":message}));
    }

    pub async fn stream(
        &self,
        source: impl AsyncRead + Unpin,
        secrets: Arc<Vec<String>>,
        announce: tokio::sync::mpsc::Sender<String>,
    ) {
        let mut reader = BufReader::new(source);
        let mut line = Vec::new();
        let mut overflow = false;
        loop {
            line.clear();
            let Ok(n) = (&mut reader)
                .take((MAX_LINE + 1) as u64)
                .read_until(b'\n', &mut line)
                .await
            else {
                break;
            };
            if n == 0 {
                break;
            }
            if overflow || n > MAX_LINE {
                overflow = line.last() != Some(&b'\n');
                continue;
            }
            let Ok(raw) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let Some(msg) = raw["msg"].as_str() else {
                continue;
            };
            if let Some(port) = msg
                .strip_prefix("Serving remote control on http://127.0.0.1:")
                .and_then(|s| s.strip_suffix('/'))
                .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|p| *p != 0)
            {
                let _ = announce.try_send(format!("http://127.0.0.1:{port}/"));
            }
            self.record(&raw, msg, &secrets);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_headers_urls_and_inline_overrides() {
        for text in [
            "url https://u:unsafe@host",
            "Authorization: Bearer unsafe",
            "'token': 'unsafe'",
            ":s3,key='unsafe':bucket",
            "x-amz-security-token=unsafe",
        ] {
            let safe = redact(text);
            assert!(safe.contains(MASK) && !safe.contains("unsafe"));
        }
        assert!(!sanitize("rpc private", &["private".into()]).contains("private"));
        assert_eq!(
            redact(r#"1drive,pass="C:\dir\",other="foo""bar":dir/file"#),
            "1drive,[redacted]:dir/file"
        );
        assert_eq!(
            redact(":sftp,key_pem=SYNTHETIC KEY MATERIAL://path"),
            ":sftp,[redacted]://path"
        );
        assert_eq!(
            redact("https://u:unsafe@host/path"),
            "https://[redacted]@host/path"
        );
        assert_eq!(
            redact("Authorization: Digest username=\"u\", response=\"value\""),
            "Authorization: [redacted]"
        );
        assert_eq!(
            redact(&"☁".repeat(MAX_MESSAGE + 1)).chars().count(),
            MAX_MESSAGE
        );
    }
    #[tokio::test]
    async fn only_accepts_exact_loopback_announcement() {
        let logs = Logs::default();
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut stream = "x".repeat(MAX_LINE + 1);
        for url in [
            "https://127.0.0.1:1/",
            "http://127.0.0.1:2/extra",
            "http://127.0.0.1:0/",
            "http://127.0.0.1:123/",
        ] {
            stream.push_str(&format!(
                "\n{}",
                json!({"msg":format!("Serving remote control on {url}")})
            ));
        }
        logs.stream(stream.as_bytes(), Arc::new(Vec::new()), tx)
            .await;
        assert_eq!(rx.recv().await.unwrap(), "http://127.0.0.1:123/");
        let ids: Vec<_> = logs
            .entries()
            .iter()
            .map(|l| l["id"].as_u64().unwrap())
            .collect();
        assert_eq!(ids.len(), 4);
        assert!(ids.is_sorted_by(|newer, older| newer > older));
    }
}
