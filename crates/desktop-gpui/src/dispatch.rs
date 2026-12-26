use super::*;
use ludyrudy_core::operations;

impl Desktop {
    pub(crate) fn invoke(&mut self, method: &'static str, args: Value, cx: &mut Context<Self>) {
        if self.quitting {
            return;
        }
        let read = matches!(method, "browse" | "quota");
        if !read && self.pending.contains(method) {
            return;
        }
        if method == "cancelBrowse" {
            self.cancel_read("browse");
            return;
        }
        let engine = self.engine.clone();
        let session = self.data["daemon"]["sessionId"].clone();
        let expected = session.clone();
        if matches!(method, "stopDaemon" | "restartDaemon") {
            self.cancel_read("browse");
            self.cancel_read("quota");
        }
        self.pending.insert(method);
        let work = tokio_bridge::spawn(cx, async move {
            let mut engine = engine.lock().await;
            if expected != *engine.session()
                && !matches!(
                    method,
                    "initialize"
                        | "poll"
                        | "restartDaemon"
                        | "startDaemon"
                        | "stopDaemon"
                        | "updateGeneral"
                        | "updateNotifications"
                        | "updateUpdates"
                )
            {
                return Err("The daemon session changed. Reopen this view and try again.".into());
            }
            if read && method == "browse" {
                let client = engine.client().ok_or("Connect to rclone first.")?;
                drop(engine);
                return Ok::<_, String>((
                    operations::browse(&client, &args[0]).await,
                    None,
                    vec![],
                ));
            }
            let result = match method {
                "initialize" if engine.auto_start() => engine.start().await.map(|_| Value::Null),
                "initialize" | "poll" => Ok(Value::Null),
                "openAuth" => engine.invoke("authStatus", args).await,
                _ => engine.invoke(method, args).await,
            };
            let snapshot = if read
                || matches!(
                    method,
                    "authStatus"
                        | "openAuth"
                        | "generateSecret"
                        | "completedTransfers"
                        | "remoteEditor"
                        | "remoteFeatures"
                        | "unusedDriveLetters"
                ) {
                None
            } else {
                Some(engine.snapshot().await)
            };
            Ok((result, snapshot, engine.take_events()))
        });
        let task = cx.spawn(async move |this, cx| {
            let result = work.await.map_err(|e| e.to_string()).and_then(|r| r);
            this.update(cx, |s, cx| {
                s.pending.remove(method);
                if read && session != s.data["daemon"]["sessionId"] {
                    return;
                }
                let response = result.and_then(|(response, snapshot, events)| {
                    let state = match snapshot.transpose() {
                        Ok(state) => state,
                        Err(error) => {
                            s.deliver(events, cx);
                            return Err(error);
                        }
                    };
                    if let Some(next) = state {
                        let changed = next != s.data;
                        s.data = next;
                        if changed || !events.is_empty() {
                            s.deliver(events, cx);
                        }
                        if changed {
                            cx.notify();
                        }
                        if let Some(tray) = &mut s.tray {
                            tray.sync(&s.data);
                        }
                        if matches!(method, "poll" | "initialize") {
                            let now = std::time::Instant::now();
                            s.speeds
                                .retain(|(t, _)| now.duration_since(*t) <= Duration::from_secs(60));
                            if let Some(speed) = s.data["stats"]["speed"].as_f64() {
                                s.speeds.push_back((now, speed));
                                if speed > 0. && matches!(s.page, "Dashboard" | "Transfers") {
                                    cx.notify();
                                }
                            }
                        }
                    } else if !events.is_empty() {
                        s.deliver(events, cx);
                    }
                    response
                });
                match response {
                    Ok(value) => {
                        match method {
                            "openAuth" => {
                                if let Some(url) = value["url"].as_str().filter(|s| {
                                    s.starts_with("http://127.0.0.1:")
                                        || s.starts_with("http://localhost:")
                                        || s.starts_with("https://")
                                }) {
                                    cx.open_url(url)
                                }
                            }
                            "revealMount" | "openPath" if !s.demo => {
                                if let Some(path) = value.as_str() {
                                    cx.open_with_system(path.as_ref())
                                }
                            }
                            "setConfigPassword" => {
                                s.fields.remove("password");
                            }
                            "poll" => return,
                            _ => {}
                        }
                        s.results.insert(method, value);
                        s.after_invoke(method, cx);
                    }
                    Err(error) => {
                        s.after_failed_invoke(method);
                        let message = ludyrudy_core::log::redact(&error);
                        s.error = Some(message)
                    }
                }
                cx.notify();
            })
            .ok();
        });
        // Replacing a read drops both the GPUI task and the underlying Tokio request.
        self.tasks.insert(method, task);
    }
    fn cancel_read(&mut self, key: &str) {
        self.tasks.remove(key);
        self.pending.remove(key);
    }
}
