use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};

fn can_authorize(data: &Value) -> bool {
    data["prereqs"]["rclonePath"].is_string()
}

#[test]
fn authorization_uses_local_rclone_with_an_attached_daemon() {
    let mut data = json!({"daemon":{"attached":true,"binaryPath":null},"prereqs":{"rclonePath":"/usr/bin/rclone"}});
    assert!(can_authorize(&data));
    data["prereqs"]["rclonePath"] = Value::Null;
    assert!(!can_authorize(&data));
    data["daemon"] = json!({"attached":false,"binaryPath":"/previous/rclone"});
    assert!(!can_authorize(&data));
}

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
        let t = self.theme;
        let auth = &self.view["auth"];
        let state = string(&auth["state"]);
        let mut form = self
            .sunken_panel()
            .gap_2()
            .child(bold("Connect your account").font_weight(FontWeight::BOLD));
        if state == "starting" {
            form = form.child("Waiting for the authorization link…");
        }
        if let Some(url) = auth["url"].as_str() {
            form = form
                .child(div().font_family(MONO).child(url.to_owned()))
                .child(
                    row()
                        .child(self.button("open-auth", "Open browser", true, cx, |s, cx| {
                            if !s.pending.contains("openAuth") {
                                s.invoke("openAuth", json!([s.view["auth"]["id"]]), cx);
                            }
                        }))
                        .child(self.button("copy-auth", "Copy link", false, cx, |s, cx| {
                            cx.write_clipboard(
                                gpui::ClipboardKind::Standard,
                                gpui::ClipboardItem::new_string(text(&s.view["auth"]["url"])),
                            );
                        })),
                );
        }
        if state == "completed" {
            form = form.child(div().text_color(t.green).child("Authorized"));
        }
        if let Some(error) = auth["error"].as_str() {
            form = form.child(div().text_color(t.red_light).child(error.to_owned()));
        }
        if matches!(state, "starting" | "awaiting" | "completed") {
            return form.child(
                self.button(
                    "cancel-auth",
                    "Cancel authorization",
                    false,
                    cx,
                    Self::cancel_auth,
                )
                .self_start(),
            );
        }
        let editing = self.panel == Some("updateRemote");
        // Sign-in runs this computer's rclone, even with an attached daemon.
        let local = can_authorize(&self.data);
        let ready = local
            && !self.pending.contains("startAuth")
            && (editing || self.remote_name_problem().is_none());
        form.when(!local, |d| {
            d.child(self.secondary("Signing in runs rclone on this computer, and none was found. Install rclone on this computer, or set Custom binary path in Settings → Daemon & Security, then restart rclone."))
        })
        .child(
            self.button_when(
                ready,
                "start-auth",
                if editing {
                    "Reconnect account"
                } else {
                    "Authorize"
                },
                false,
                cx,
                |s, cx| {
                    let mut draft =
                        json!({"type":s.value("type"),"parameters":s.remote_parameters()});
                    if s.panel == Some("updateRemote") {
                        draft["name"] = json!(s.value("name"));
                    }
                    s.view["authParams"] = params_id(s);
                    s.invoke("startAuth", json!([draft]), cx)
                },
            )
            .self_start(),
        )
    }
    pub(super) fn remote_step(
        &self,
        title: &str,
        description: &str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let step = &self.view["configStep"];
        let question = string(&step["question"]).to_owned();
        let editing = self.panel == Some("updateRemote");
        let changed = ["client_id", "client_secret"]
            .into_iter()
            .any(|k| !self.remote_parameters()[k].is_null());
        let copy = step_copy(
            &question,
            self.view["auth"]["state"] == "completed",
            changed,
        );
        let edit =
            |id: &'static str, label: &'static str, primary: bool, cx: &mut Context<Self>| {
                self.button(id, label, primary, cx, |s, _| {
                    s.view["configStep"] = Value::Null
                })
            };
        let mut body = col();
        let mut actions =
            row()
                .justify_end()
                .child(self.button("close-step", "Close", false, cx, |s, _| s.dismiss()));
        if let Some(copy) = copy {
            body = body.child(
                self.sunken_panel()
                    .gap_1()
                    .child(bold(copy.title).font_weight(FontWeight::BOLD))
                    .child(self.secondary(copy.body)),
            );
            if let Some(label) = copy.edit.filter(|_| editing) {
                let only = copy.answer.is_none();
                actions = actions.child(edit("edit-step", label, only, cx));
            }
            if let Some(label) = copy.answer {
                let shared = question == "shared-client";
                actions =
                    actions.child(self.button("continue-step", label, true, cx, move |s, cx| {
                        if s.data["daemon"]["sessionId"] == s.view["scope"] {
                            s.invoke(
                                "continueRemoteConfig",
                                json!([s.view["configStep"]["id"], shared]),
                                cx,
                            );
                        }
                    }));
            }
        } else {
            body = body.child(self.banner(text(&step["message"]), true));
            if editing {
                actions = actions.child(edit("edit-step", "Edit settings", false, cx));
            }
        }
        self.drawer(
            title,
            description,
            body.into_any_element(),
            actions.into_any_element(),
            cx,
        )
    }
}

/// Copy for a question rclone asks after saving. `edit` returns to the form, `answer` accepts.
struct StepCopy {
    title: &'static str,
    body: &'static str,
    edit: Option<&'static str>,
    answer: Option<&'static str>,
}
/// A sign-in token is bound to its OAuth client, so changing the client without signing in leaves it stale.
fn step_copy(question: &str, signed_in: bool, client_changed: bool) -> Option<StepCopy> {
    Some(match question {
        "shared-client" => StepCopy {
            title: "Use rclone’s shared client?",
            body: "No client ID is set, so rclone will connect with the client it shares with all rclone users. It works, but it is often rate-limited. Your own client ID and secret avoid that.",
            edit: Some("Enter my own client"),
            answer: Some("Use shared client"),
        },
        "refresh-token" if signed_in => StepCopy {
            title: "Finish connecting your account",
            body: "Your new account sign-in is saved with this remote.",
            edit: None,
            answer: Some("Finish"),
        },
        "refresh-token" if client_changed => StepCopy {
            title: "Sign in again to use the new client",
            body: "Your new client ID and secret are saved. Your account sign-in still belongs to the old client and will stop working, so sign in again, then save.",
            edit: Some("Sign in again"),
            answer: None,
        },
        "refresh-token" => StepCopy {
            title: "Keep your account sign-in?",
            body: "Your changes are saved. This remote is still signed in to your account, and keeping that sign-in is usually right.",
            edit: Some("Sign in again"),
            answer: Some("Keep sign-in"),
        },
        "shared-drive" => StepCopy {
            title: "Shared drives are set separately",
            body: "LudyRudy can’t pick a Google shared drive during setup. To use one, set its ID in Advanced options under team_drive.",
            edit: None,
            answer: Some("Continue without shared drive"),
        },
        _ => return None,
    })
}
