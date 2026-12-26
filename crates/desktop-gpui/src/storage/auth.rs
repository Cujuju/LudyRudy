use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};

fn params_id(s: &Desktop) -> Value {
    let mut hash = DefaultHasher::new();
    s.value("type").hash(&mut hash);
    s.remote_parameters().to_string().hash(&mut hash);
    json!(hash.finish())
}
impl Desktop {
    fn cancel_auth(&mut self, cx: &mut Context<Self>) {
        let session = self.view["auth"].take();
        if session["id"].is_string() {
            self.invoke("cancelAuth", json!([session["id"]]), cx);
        }
        self.tasks.remove("auth-wait");
    }
    pub(crate) fn prepare_auth(&mut self, cx: &mut Context<Self>) {
        if !self.view["auth"].is_null()
            && (!matches!(self.panel, Some("createRemote" | "updateRemote"))
                || self.view["authParams"] != params_id(self))
        {
            self.cancel_auth(cx);
        }
    }
    fn watch_auth(&mut self, cx: &mut Context<Self>) {
        let id = self.view["auth"]["id"].clone();
        if !matches!(string(&self.view["auth"]["state"]), "starting" | "awaiting") {
            return;
        }
        let wait = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_secs(1)).await;
            let _ = this.update(cx, |s, cx| {
                if s.view["auth"]["id"] == id {
                    s.invoke("authStatus", json!([id]), cx);
                }
            });
        });
        self.tasks.insert("auth-wait", wait);
    }
    pub(crate) fn remote_result(&mut self, method: &str, cx: &mut Context<Self>) {
        match method {
            "generateSecret" => {
                let secret = self.results.remove(method).unwrap_or_default();
                if self.panel == Some("createCryptRemote") && secret.is_string() {
                    self.fields
                        .insert(text(&self.view["generatedField"]), text(&secret));
                }
            }
            "remoteEditor" => {
                if !matches!(self.panel, Some("createRemote" | "updateRemote")) {
                    self.results.remove(method);
                    return;
                }
                self.view["configStep"] = self.answer(method)["configuration"].clone();
                let kind = self.value("type").to_owned();
                if !kind.is_empty() {
                    self.select_provider(&kind);
                }
            }
            "startAuth" | "authStatus" => {
                let result = self.results.remove(method).unwrap_or_default();
                if method == "authStatus" && self.view["auth"]["id"] != result["id"] {
                    return;
                }
                self.view["auth"] = result;
                self.prepare_auth(cx);
                self.watch_auth(cx);
            }
            "cancelAuth" => {}
            _ => {
                if !matches!(
                    self.panel,
                    Some("createRemote" | "updateRemote" | "createCryptRemote")
                ) {
                    return;
                }
                if self.answer(method)["state"] == "complete" {
                    let name = self.value("name").to_owned();
                    let mount =
                        self.panel == Some("createCryptRemote") && self.value("mount") == "true";
                    self.cancel_auth(cx);
                    self.dismiss();
                    self.select_storage(&name, "");
                    if mount {
                        self.open_mount(&name, Value::Null, cx);
                    }
                } else {
                    self.view["configStep"] = self.answer(method).clone();
                }
            }
        }
    }
    pub(super) fn authorization(&self, cx: &mut Context<Self>) -> Div {
        let auth = &self.view["auth"];
        let mut form = self
            .card()
            .p_3()
            .gap_2()
            .child(bold("Connect your account"));
        if auth["state"] == "starting" {
            form = form.child(self.muted("Waiting for the authorization link…"));
        }
        if auth["state"] == "completed" {
            form = form.child(self.muted("Authorized").text_color(self.theme.green));
        }
        if auth["error"].is_string() {
            form = form.child(
                self.muted(text(&auth["error"]))
                    .text_color(self.theme.red_light),
            );
        }
        if auth["url"].is_string() {
            form = form.child(
                row()
                    .child(self.command(
                        "open-auth",
                        "Open browser",
                        "openAuth",
                        json!([auth["id"]]),
                        cx,
                    ))
                    .child(self.button("copy-auth", "Copy link", false, cx, |s, cx| {
                        cx.write_to_clipboard(gpui::ClipboardItem::new_string(text(
                            &s.view["auth"]["url"],
                        )));
                    })),
            );
        }
        if matches!(
            string(&auth["state"]),
            "starting" | "awaiting" | "completed"
        ) {
            form.child(self.button(
                "cancel-auth",
                "Cancel authorization",
                false,
                cx,
                Self::cancel_auth,
            ))
        } else {
            form.child(self.button(
                "start-auth",
                if self.panel == Some("updateRemote") {
                    "Reconnect account"
                } else {
                    "Authorize"
                },
                false,
                cx,
                |s, cx| {
                    if s.pending.contains("startAuth") {
                        return;
                    }
                    let mut draft =
                        json!({"type":s.value("type"),"parameters":s.remote_parameters()});
                    if s.panel == Some("updateRemote") {
                        draft["name"] = json!(s.value("name"));
                    }
                    s.view["authParams"] = params_id(s);
                    s.invoke("startAuth", json!([draft]), cx)
                },
            ))
        }
    }
    pub(super) fn remote_step(&self, title: &str, cx: &mut Context<Self>) -> AnyElement {
        let step = &self.view["configStep"];
        let question = string(&step["question"]);
        let shared = question == "shared-client";
        let changed = ["client_id", "client_secret"]
            .into_iter()
            .any(|k| !self.remote_parameters()[k].is_null());
        let fresh = self.view["auth"]["state"] == "completed";
        let (message, label) = match question {
            "shared-client" => (
                "Use rclone’s shared client? It is often rate-limited. Your own client ID and secret avoid that.",
                "Use shared client",
            ),
            "shared-drive" => (
                "Shared drives are set separately. To use one, set its ID in Advanced options under team_drive.",
                "Continue without shared drive",
            ),
            "refresh-token" if fresh => (
                "Your new account sign-in is saved with this remote.",
                "Finish",
            ),
            "refresh-token" if changed => (
                "Your account sign-in still belongs to the old client. Sign in again to use the new client.",
                "",
            ),
            "refresh-token" => (
                "Keep your account sign-in? Your changes are saved.",
                "Keep sign-in",
            ),
            _ => (string(&step["message"]), ""),
        };
        let mut actions =
            row()
                .justify_end()
                .child(self.button("close-step", "Close", false, cx, |s, _| s.dismiss()));
        if self.panel == Some("updateRemote") {
            actions =
                actions.child(
                    self.button("edit-step", "Edit settings", false, cx, |s, _| {
                        s.view["configStep"] = Value::Null
                    }),
                );
        }
        if !label.is_empty() {
            actions = actions.child(self.button("continue-step", label, true, cx, move |s, cx| {
                if s.data["daemon"]["sessionId"] == s.view["scope"] {
                    s.invoke(
                        "continueRemoteConfig",
                        json!([s.view["configStep"]["id"], shared]),
                        cx,
                    );
                }
            }));
        }
        self.drawer(
            title,
            col().child(message.to_owned()).into_any_element(),
            actions.into_any_element(),
            cx,
        )
    }
}
