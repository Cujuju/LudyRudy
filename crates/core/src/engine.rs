use crate::operations::Event;
use crate::{auth, daemon::Daemon, demo, installer, operations::Operations, profile, rc::Client};
use serde_json::{Value, json};
const LOG_LIMIT: usize = 200;

pub struct Engine {
    events: Vec<Event>,
    demo: Option<Client>,
    daemon: Option<Daemon>,
    active: Option<Operations>,
    settings: Value,
    settings_problem: Option<String>,
    config_access: Option<Result<profile::ConfigAccess, String>>,
    logs: Vec<Value>,
    prereqs: Option<Value>,
    observed_at: Option<std::time::Instant>,
    failure: Option<String>,
}

impl Engine {
    pub fn take_events(&mut self) -> Vec<Event> {
        if let Some(active) = &mut self.active {
            self.events.append(&mut active.events);
        }
        std::mem::take(&mut self.events)
    }
    pub fn settings(&self) -> &Value {
        &self.settings
    }
    pub fn new(demo: bool) -> Result<Self, String> {
        let (settings, settings_problem) = if demo {
            (demo::settings(), None)
        } else {
            profile::dir()?;
            match profile::load() {
                Ok(settings) => (settings, None),
                Err(error) => (profile::defaults(), Some(error)),
            }
        };
        Ok(Self {
            events: Vec::new(),
            demo: demo.then(Client::demo),
            daemon: None,
            active: None,
            settings,
            settings_problem,
            config_access: None,
            logs: vec![],
            failure: None,
            prereqs: None,
            observed_at: None,
        })
    }
    pub fn auto_start(&self) -> bool {
        self.settings_problem.is_none()
            && (self.settings["daemon"]["autoStart"] == true || self.attached())
    }
    fn attached(&self) -> bool {
        self.demo.is_some()
            || profile::argument("--rclone-endpoint").is_some()
            || self.settings["daemon"]["endpoint"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
    }
    pub fn client(&self) -> Option<Client> {
        self.active.as_ref().map(|o| o.client.clone())
    }
    pub fn session(&self) -> &Value {
        self.active
            .as_ref()
            .map(|a| &a.status["sessionId"])
            .unwrap_or(&Value::Null)
    }
    fn record(&mut self, level: &str, message: &str) {
        self.logs.push(json!({"id":crate::log::next_id(),"source":"app","level":level,"ts":chrono::Utc::now().to_rfc3339(),"message":crate::log::redact(message)}));
        self.logs.drain(..self.logs.len().saturating_sub(LOG_LIMIT));
    }
    pub async fn start(&mut self) -> Result<(), String> {
        if let Some(issue) = &self.settings_problem {
            return Err(issue.clone());
        }
        if self.active.is_some() {
            return Ok(());
        }
        self.failure = None;
        self.config_access = None;
        let (client, status) = if let Some(client) = &self.demo {
            (client.clone(), demo::status())
        } else {
            match Daemon::start().await {
                Ok(d) => {
                    let pair = (d.client.clone(), d.status.clone());
                    self.daemon = Some(d);
                    pair
                }
                Err(e) => {
                    self.failure = Some(e.clone());
                    self.events
                        .push(Event::ConnectionFailed(crate::log::redact(&e)));
                    self.record("error", &e);
                    return Err(e);
                }
            }
        };
        self.active = Some(Operations::new(client, status, self.settings.clone()));
        self.observed_at = Some(std::time::Instant::now());
        self.prereqs = None;
        self.record("info", "Connected to rclone.");
        Ok(())
    }
    pub async fn stop(&mut self) {
        if self.demo.is_none() {
            auth::stop().await;
        }
        if let Some(mut d) = self.daemon.take() {
            d.stop().await;
            self.logs.extend(d.logs());
        }
        if let Some(mut active) = self.active.take() {
            self.events.append(&mut active.events);
        }
        self.failure = None;
        self.config_access = None;
        self.record("info", "Disconnected from rclone.");
    }
    pub async fn snapshot(&mut self) -> Result<Value, String> {
        if self
            .observed_at
            .is_none_or(|at| at.elapsed() >= crate::operations::INVENTORY_INTERVAL)
        {
            self.observed_at = Some(std::time::Instant::now());
            if let Some(daemon) = &mut self.daemon
                && daemon.refresh_attached().await.unwrap_or(false)
            {
                auth::stop().await;
                self.active = Some(Operations::new(
                    daemon.client.clone(),
                    daemon.status.clone(),
                    self.settings.clone(),
                ));
                self.record("info", "Reconnected to the new rclone session.");
            }
        }
        if self.daemon.as_mut().is_some_and(Daemon::exited) {
            self.stop().await;
            self.events.push(Event::DaemonExited);
            self.failure = Some("The managed rclone daemon exited.".into());
            self.record("error", "The managed rclone daemon exited.");
        }
        let mut state = if let Some(active) = &mut self.active {
            active.snapshot().await?
        } else {
            json!({"settings":self.settings,"daemon":{"state":if self.failure.is_some(){"error"}else{"stopped"},
            "attached":self.attached(),"mode":if self.attached(){"attached"}else{"managed"},"error":self.failure,
            "requiresPassword":self.failure.as_deref()==Some(crate::daemon::LOCKED)},
            "remotes":[],"runs":[],"jobRuns":[],"mounts":[],"stale":{}})
        };
        let mut logs = self.logs.clone();
        if let Some(d) = &self.daemon {
            logs.extend(d.logs());
        }
        logs.sort_by(|a, b| b["ts"].as_str().cmp(&a["ts"].as_str()));
        logs.truncate(LOG_LIMIT);
        state["logs"] = json!(logs);
        state["settingsProblem"] = json!(self.settings_problem);
        if self.demo.is_none() {
            if self.active.is_none() && !self.attached() && self.settings_problem.is_none() {
                if self.config_access.is_none() {
                    self.config_access = Some(
                        profile::ConfigAccess::inspect(&self.settings, self.failure.is_some())
                            .await,
                    );
                }
                let daemon = &mut state["daemon"];
                use profile::ConfigAccess;
                match self.config_access.as_ref().unwrap() {
                    Ok(access) => {
                        daemon["configEncrypted"] = json!(*access != ConfigAccess::Plain);
                        daemon["requiresPassword"] =
                            json!(matches!(access, ConfigAccess::Locked { .. }));
                        daemon["electronPassword"] =
                            json!(matches!(access, ConfigAccess::Locked { electron: true }));
                    }
                    Err(error) => daemon["configError"] = json!(error),
                }
            }
            if self.prereqs.is_none() {
                self.prereqs = Some(crate::prereqs::status(&self.settings).await);
            }
            state["prereqs"] = self.prereqs.clone().unwrap_or_default();
        }
        Ok(state)
    }
    pub async fn invoke(&mut self, method: &str, args: Value) -> Result<Value, String> {
        let result = self.execute(method, args).await;
        if let Err(e) = &result {
            self.record("error", e);
        }
        result
    }
    async fn execute(&mut self, method: &str, args: Value) -> Result<Value, String> {
        if let Some(issue) = &self.settings_problem
            && !(method == "openPath" && args[0] == "data")
        {
            return Err(issue.clone());
        }
        match method {
            "openPath" if self.demo.is_none() => {
                let path = match args[0].as_str() {
                    Some("config") => {
                        profile::configured_path(&self.settings, "configPath", "rclone.conf")?
                            .parent()
                            .ok_or("Invalid config path")?
                            .to_owned()
                    }
                    Some("cache") => {
                        profile::configured_path(&self.settings, "defaultCacheDir", "cache")?
                    }
                    Some("data") => profile::dir()?,
                    _ => return Err("Unknown application directory.".into()),
                };
                tokio::fs::create_dir_all(&path)
                    .await
                    .map_err(|e| e.to_string())?;
                return Ok(json!(path));
            }
            "startDaemon" | "restartDaemon" => {
                if method == "restartDaemon" {
                    self.stop().await;
                }
                self.start().await?;
                return Ok(Value::Null);
            }
            "stopDaemon" => {
                self.stop().await;
                return Ok(Value::Null);
            }
            "updateRclone" | "setConfigPassword" | "startAuth" if self.demo.is_some() => {
                return Err("Unavailable in demo mode.".into());
            }
            "updateRclone" => {
                self.prereqs = None;
                return installer::update().await;
            }
            "refresh" => {
                self.prereqs = None;
                self.config_access = None;
                self.observed_at = None;
            }
            "setConfigPassword" => {
                if self.attached() {
                    return Err("Manage encryption on the daemon host.".into());
                }
                let password = match args.get(0) {
                    Some(Value::Null) => None,
                    Some(Value::String(s)) if !s.is_empty() => Some(s.as_str()),
                    _ => return Err("Enter a config password.".into()),
                };
                let running = self.active.is_some();
                let unlocking = match args.get(1).and_then(Value::as_str) {
                    Some("unlock") => true,
                    Some("change") => false,
                    None => self.failure.as_deref() == Some(crate::daemon::LOCKED),
                    _ => return Err("Unknown encryption action.".into()),
                };
                if running && unlocking {
                    return Err("The daemon is already running. Refresh the config status.".into());
                }
                let resume = unlocking && self.failure.is_some();
                if running {
                    self.stop().await;
                }
                self.config_access = None;
                let result = profile::apply_password(&self.settings, password, unlocking).await;
                if result.is_ok() {
                    self.failure = None;
                } else if result
                    .as_ref()
                    .is_err_and(|error| error == crate::daemon::LOCKED)
                {
                    self.failure = Some(crate::daemon::LOCKED.into());
                }
                if running || (resume && result.is_ok()) {
                    self.start().await?;
                }
                result?;
                return Ok(Value::Null);
            }
            "updateGeneral" | "updateNotifications" | "updateUpdates" | "updateDaemon" => {
                let key = match method {
                    "updateGeneral" => "general",
                    "updateNotifications" => "notifications",
                    "updateUpdates" => "updates",
                    _ => "daemon",
                };
                let mut next = self.settings.clone();
                let patch = args[0].as_object().ok_or("Expected a settings patch.")?;
                for (name, value) in patch {
                    let entry = next[key].get_mut(name).ok_or("Unknown setting.")?;
                    if entry.is_boolean() != value.is_boolean()
                        || entry.is_string() != value.is_string()
                    {
                        return Err("Invalid setting type.".into());
                    }
                    *entry = value.clone();
                }
                if method == "updateDaemon" && self.demo.is_none() {
                    crate::prereqs::validate(&next, &args[0]).await?;
                    self.prereqs = None;
                    self.config_access = None;
                }
                if self.demo.is_none() {
                    profile::save(&next)?;
                    if method == "updateGeneral"
                        && profile::login::supported()
                        && (patch.contains_key("launchAtLogin")
                            || (next["general"]["launchAtLogin"] == true
                                && patch.contains_key("startMinimized")))
                        && let Err(error) = profile::login::apply(
                            &next["general"],
                            patch.contains_key("launchAtLogin"),
                        )
                    {
                        profile::save(&self.settings)?;
                        return Err(error);
                    }
                }
                self.settings = next;
                if let Some(active) = &mut self.active {
                    active.settings = self.settings.clone();
                }
                return Ok(self.settings.clone());
            }
            _ => {}
        }
        let Some(active) = self.active.as_mut() else {
            let mut next = self.settings.clone();
            let reply = crate::operations::offline(&mut next, method, &args).await?;
            if next != self.settings {
                if self.demo.is_none() {
                    profile::save(&next)?;
                }
                self.settings = next;
            }
            return Ok(reply);
        };
        let reply = active.invoke(method, args).await;
        if active.settings != self.settings {
            if self.demo.is_none()
                && let Err(e) = profile::save(&active.settings)
            {
                active.settings = self.settings.clone();
                return Err(e);
            }
            self.settings = active.settings.clone();
        }
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn mount_events_are_drained_once_even_across_disconnect() {
        let mut engine = Engine::new(true).unwrap();
        engine.start().await.unwrap();
        for disconnect in [false, true] {
            assert!(
                engine
                    .invoke("mountProfile", json!(["unbound-mount"]))
                    .await
                    .is_err()
            );
            if disconnect {
                engine.stop().await;
            }
            engine.snapshot().await.unwrap();
            assert_eq!(
                engine.take_events(),
                [Event::MountFailed("Media Library".into())]
            );
            engine.snapshot().await.unwrap();
            assert!(engine.take_events().is_empty());
        }
    }
    #[tokio::test]
    async fn demo_round_trip() {
        let mut engine = Engine::new(true).unwrap();
        engine.start().await.unwrap();
        let state = engine.snapshot().await.unwrap();
        assert_eq!(
            state["remotes"].as_array().unwrap().len(),
            5,
            "{:?}",
            state["stale"]
        );
        assert_eq!(
            state["mounts"][0]["profileId"], "personal-vault",
            "{:?}",
            state["stale"]
        );
        assert_eq!(state["stats"]["speed"], 8 * 1024 * 1024);
        let dir = json!({"remote":"gdrive","path":""});
        let entries = engine.invoke("browse", json!([dir])).await.unwrap();
        assert!(
            entries
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["name"] == "Photos")
        );
        engine
            .invoke("mkdir", json!([dir, "new-folder"]))
            .await
            .unwrap();
        let updated = engine.invoke("browse", json!([dir])).await.unwrap();
        assert_eq!(
            updated.as_array().unwrap().len(),
            entries.as_array().unwrap().len() + 1
        );
        assert!(
            updated
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["name"] == "new-folder" && e["isDir"] == true)
        );
        assert!(engine.invoke("updateRclone", json!([])).await.is_err());
        engine.stop().await;
        assert!(engine.invoke("browse", json!([dir])).await.is_err());
        engine.start().await.unwrap();
        assert_eq!(
            engine.invoke("browse", json!([dir])).await.unwrap(),
            updated
        );
    }
}
