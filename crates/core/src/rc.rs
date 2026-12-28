//! RC transport. Never include daemon error bodies or request parameters in UI errors.
mod response;
#[cfg(test)]
pub(crate) mod tests;

use reqwest::{StatusCode, Url, redirect::Policy};
use serde_json::{Value, json};
use std::{net::IpAddr, sync::Arc, time::Duration};
use tokio::time::{Instant, sleep};

const REQUEST: Duration = Duration::from_secs(5);
const REMOTE: Duration = Duration::from_secs(30);
const MOUNT: Duration = Duration::from_secs(60);
const STATUS_GRACE: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(250);
const MAX_ERROR_BYTES: usize = 16 * 1024;
const TRANSIENT_MOUNT: &str = "The mount backend is temporarily unavailable.";
pub(crate) fn retryable_mount_error(message: &str) -> bool {
    message == TRANSIENT_MOUNT
        || message.starts_with("Could not reach rclone for ")
        || message.starts_with("rclone ") && message.ends_with(" timed out.")
}
const INVALID_ENDPOINT: &str =
    "Use an HTTP(S) rclone endpoint without embedded credentials, query, or fragment.";

#[derive(Clone)]
pub struct Client(Arc<Connection>);

struct Connection {
    demo: Option<std::sync::Mutex<crate::demo::Demo>>,
    endpoint: Url,
    http: reqwest::Client,
    auth: Option<(String, String)>,
}

struct Failure {
    message: String,
    uncertain: bool,
}

impl Failure {
    fn permanent(message: String) -> Self {
        Self {
            message,
            uncertain: false,
        }
    }

    fn network(method: &str, error: reqwest::Error) -> Self {
        let message = if error.is_timeout() {
            format!("rclone {method} timed out.")
        } else {
            format!("Could not reach rclone for {method}.")
        };
        Self {
            message,
            uncertain: true,
        }
    }

    async fn http(method: &str, mut reply: reqwest::Response, immutable: bool) -> Self {
        let code = reply.status();
        if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            return Self::permanent("Check the rclone RC credentials and permissions.".into());
        }
        let mut body = Vec::new();
        if reply
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .unwrap_or_default()
                    .trim()
                    .eq_ignore_ascii_case("application/json")
            })
        {
            while let Ok(Some(chunk)) = reply.chunk().await {
                if body.len() + chunk.len() > MAX_ERROR_BYTES {
                    body.clear();
                    break;
                }
                body.extend_from_slice(&chunk);
            }
        }
        let data: Value = serde_json::from_slice(&body).unwrap_or_default();
        let error = data["error"].as_str().unwrap_or_default();
        if method == "mount/mount" && response::transient_mount(code.as_u16(), error) {
            return Self::permanent(TRANSIENT_MOUNT.into());
        }
        let message = response::diagnostic(method, error, immutable)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("rclone {method} returned HTTP {}.", code.as_u16()));
        Self {
            message,
            uncertain: matches!(code.as_u16(), 502..=504),
        }
    }
}

impl Client {
    pub fn new(endpoint: &str, auth: Option<&str>) -> Result<Self, String> {
        let mut url = Url::parse(endpoint).map_err(|_| INVALID_ENDPOINT)?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(INVALID_ENDPOINT.into());
        }
        let host = url.host_str().unwrap().trim_matches(['[', ']']);
        let loopback =
            host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        let auth = match auth {
            Some(credentials) => {
                let (user, password) = credentials
                    .split_once(':')
                    .filter(|(u, _)| !u.is_empty())
                    .ok_or(
                    "rclone credentials require a username and password separated by a colon.",
                )?;
                if !loopback && url.scheme() != "https" {
                    return Err(
                        "Use HTTPS for authenticated rclone endpoints outside loopback.".into(),
                    );
                }
                Some((user.to_owned(), password.to_owned()))
            }
            None => None,
        };
        url.set_path(&format!("{}/", url.path().trim_end_matches('/')));
        let mut builder = reqwest::Client::builder().redirect(Policy::none());
        if loopback {
            builder = builder.no_proxy();
        }
        let http = builder
            .build()
            .map_err(|_| "Could not initialize rclone HTTP client.")?;
        Ok(Self(Arc::new(Connection {
            endpoint: url,
            http,
            auth,
            demo: None,
        })))
    }

    pub fn demo() -> Self {
        let mut client = Self::new("http://127.0.0.1/", None).expect("valid demo endpoint");
        Arc::get_mut(&mut client.0).unwrap().demo =
            Some(std::sync::Mutex::new(crate::demo::Demo::default()));
        client
    }

    pub fn endpoint(&self) -> &str {
        self.0.endpoint.as_str()
    }
    pub(crate) fn is_demo(&self) -> bool {
        self.0.demo.is_some()
    }

    pub(crate) fn same_session(&self, other: &Client) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    async fn exchange(&self, method: &str, params: &Value) -> Result<Value, Failure> {
        if let Some(demo) = &self.0.demo {
            return demo
                .lock()
                .unwrap()
                .call(method, params)
                .map_err(Failure::permanent);
        }
        let Some((group, action)) = method.split_once('/') else {
            return Err(Failure::permanent("Invalid RC method.".into()));
        };
        if [group, action].iter().any(|part| {
            part.is_empty() || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }) {
            return Err(Failure::permanent("Invalid RC method.".into()));
        }
        let timeout = match method {
            "mount/mount" => MOUNT,
            "operations/stat"
            | "operations/list"
            | "operations/fsinfo"
            | "operations/about"
            | "operations/mkdir"
            | "operations/deletefile"
            | "vfs/refresh" => REMOTE,
            _ => REQUEST,
        };
        let url = self
            .0
            .endpoint
            .join(method)
            .map_err(|_| Failure::permanent(INVALID_ENDPOINT.into()))?;
        let mut request = self.0.http.post(url).timeout(timeout).json(params);
        if let Some((user, password)) = &self.0.auth {
            request = request.basic_auth(user, Some(password));
        }
        let reply = request
            .send()
            .await
            .map_err(|e| Failure::network(method, e))?;
        if !reply.status().is_success() {
            return Err(Failure::http(method, reply, params["_config"]["Immutable"] == true).await);
        }
        let data: Value = reply.json().await.map_err(|e| {
            if e.is_decode() {
                Failure {
                    message: format!("rclone {method} returned invalid JSON data."),
                    uncertain: true,
                }
            } else {
                Failure::network(method, e)
            }
        })?;
        if !response::valid(method, params["_async"] == true, &data) {
            return Err(Failure {
                message: format!("rclone {method} returned an invalid response."),
                uncertain: true,
            });
        }
        Ok(data)
    }

    pub async fn call(&self, method: &str, mut params: Value) -> Result<Value, String> {
        if params.is_null() {
            params = json!({});
        }
        if !params.is_object() {
            return Err("Invalid RC parameters.".into());
        }
        if !matches!(
            method,
            "sync/move" | "operations/copyfile" | "operations/movefile" | "operations/purge"
        ) || params.get("_async").is_some()
        {
            return self.exchange(method, &params).await.map_err(|e| e.message);
        }
        params["_async"] = json!(true);
        let unconfirmed = format!("Could not confirm whether rclone {method} completed.");
        let job = self.exchange(method, &params).await.map_err(|e| {
            if e.uncertain {
                format!("{unconfirmed} The job submission could not be verified.")
            } else {
                e.message
            }
        })?;
        let Some(session) = job["executeId"].as_str() else {
            return Err(unconfirmed);
        };
        let mut failure_since = None;
        let query = json!({"jobid":job["jobid"]});
        loop {
            let start = Instant::now();
            match self.exchange("job/status", &query).await {
                Ok(status) => {
                    failure_since = None;
                    if status["executeId"] != session {
                        return Err(format!(
                            "{unconfirmed} The daemon session could not be verified."
                        ));
                    }
                    if status["finished"] == true {
                        if status["success"] == true {
                            return Ok(status
                                .get("output")
                                .filter(|o| o.is_object())
                                .cloned()
                                .unwrap_or_else(|| json!({})));
                        }
                        return Err(response::diagnostic(
                            method,
                            status["error"].as_str().unwrap_or_default(),
                            params["_config"]["Immutable"] == true,
                        )
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("rclone {method} failed.")));
                    }
                }
                Err(e)
                    if e.uncertain
                        && failure_since.get_or_insert(start).elapsed() < STATUS_GRACE => {}
                Err(_) => return Err(format!("{unconfirmed} The job result is unavailable.")),
            }
            sleep(POLL).await;
        }
    }
}
