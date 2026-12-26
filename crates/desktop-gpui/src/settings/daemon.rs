use super::*;
impl Desktop {
    fn choose_path(&mut self, key: &'static str, cx: &mut Context<Self>) {
        let binary = key == "binaryPath";
        let picker = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: binary,
            directories: !binary,
            multiple: false,
            prompt: Some(
                if binary {
                    "Choose binary"
                } else {
                    "Choose folder"
                }
                .into(),
            ),
        });
        cx.spawn(async move |this, cx| {
            let reply = picker.await;
            let _ = this.update(cx, |s, cx| {
                if s.page != "Settings" || s.section != "Daemon & Security" {
                    return;
                }
                match reply {
                    Ok(Ok(Some(paths))) if !paths.is_empty() => {
                        let path = paths[0].to_string_lossy().into_owned();
                        s.fields.insert(key.to_owned(), path.clone());
                        s.invoke("updateDaemon", json!([{(key):path}]), cx)
                    }
                    Ok(Err(error)) => s.error = Some(error.to_string()),
                    _ => {}
                }
                cx.notify();
            });
        })
        .detach();
    }
    pub(super) fn daemon_preferences(&self, cx: &mut Context<Self>) -> Div {
        let d = &self.data["daemon"];
        let mut group = self
            .preferences("Daemon settings")
            .when(!self.demo, |g| {
                g.child(
                    self.property(
                        "Configured rclone binary",
                        self.data["prereqs"]["rclonePath"]
                            .as_str()
                            .unwrap_or("Binary not found")
                            .to_owned(),
                    ),
                )
            })
            .child(
                self.property(
                    "Running rclone binary",
                    d["binaryPath"]
                        .as_str()
                        .unwrap_or("External daemon")
                        .to_owned(),
                ),
            )
            .child(self.property("rclone version", text(&d["version"])));
        if !self.demo {
            group = group.child(self.command(
                "update-rclone",
                "Update rclone",
                "updateRclone",
                json!([]),
                cx,
            ));
            if let Some(version) = self.answer("updateRclone")["version"].as_str() {
                group = group
                    .child(self.muted(format!("rclone {version} available for the next start.")));
            }
        }
        for (key, label, hint) in [
            (
                "binaryPath",
                "Custom binary path",
                "Use managed rclone or system PATH",
            ),
            (
                "defaultCacheDir",
                "Default cache directory",
                "Use the app cache directory",
            ),
            (
                "endpoint",
                "External endpoint override",
                "Use the managed daemon",
            ),
        ] {
            group = group.child(
                row().justify_between().flex_wrap().child(label).child(
                    row()
                        .w(px(420.))
                        .child(self.field(key, hint, false, cx))
                        .when(key != "endpoint" && !self.demo, |d| {
                            d.child(
                                self.button(
                                    format!("pick-{key}"),
                                    "…",
                                    false,
                                    cx,
                                    move |s, cx| s.choose_path(key, cx),
                                )
                                .aria_label(format!("Choose {label}")),
                            )
                        })
                        .child(
                            self.button(format!("clear-{key}"), "×", false, cx, move |s, cx| {
                                s.fields.insert(key.to_owned(), String::new());
                                s.invoke("updateDaemon", json!([{(key):""}]), cx)
                            })
                            .aria_label(format!("Clear {label}")),
                        )
                        .child(self.button(
                            format!("save-{key}"),
                            "Save",
                            false,
                            cx,
                            move |s, cx| {
                                if let Some(value) = s.fields.get(key) {
                                    s.invoke("updateDaemon", json!([{(key):value}]), cx)
                                }
                            },
                        )),
                ),
            );
        }
        group = group
            .child(self.setting("daemon", "autoStart", "Auto-start daemon", cx))
            .child(self.options_row(
                "daemon",
                "defaultVfsCacheMode",
                "Default VFS cache mode",
                &[
                    ("off", "Off"),
                    ("minimal", "Minimal"),
                    ("writes", "Writes"),
                    ("full", "Full"),
                ],
                cx,
            ))
            .child(self.muted("Restart rclone to apply daemon changes."))
            .child(
                row()
                    .flex_wrap()
                    .child(self.command(
                        "restart-settings",
                        "Restart daemon",
                        "restartDaemon",
                        json!([]),
                        cx,
                    ))
                    .when(!self.demo, |r| {
                        r.children(
                            [("config", "Config"), ("cache", "Cache"), ("data", "Data")].map(
                                |(key, label)| {
                                    self.command(key, label, "openPath", json!([key]), cx)
                                },
                            ),
                        )
                    }),
            );
        if self.demo {
            return group;
        }
        let encryption = self.config_encryption(cx);
        if d["requiresPassword"] == true {
            col().flex_none().child(encryption).child(group)
        } else {
            col().flex_none().child(group).child(encryption)
        }
    }

    fn config_encryption(&self, cx: &mut Context<Self>) -> Div {
        let d = &self.data["daemon"];
        let mut group = self.preferences("rclone.conf encryption");
        if d["attached"] == true || self.data["settings"]["daemon"]["endpoint"] != "" {
            return group.child(self.muted("Manage config encryption on the host running rclone."));
        }
        if let Some(error) = d["configError"].as_str() {
            return group
                .child(
                    div()
                        .text_color(self.theme.red_light)
                        .child(error.to_owned()),
                )
                .child(self.command("refresh-encryption", "Retry", "refresh", json!([]), cx));
        }
        let locked = d["requiresPassword"] == true;
        let protected = d["configEncrypted"] == true;
        let (state, hint, action) = if locked {
            let label = if d["error"].is_string() {
                "Unlock and start"
            } else {
                "Unlock config"
            };
            ("Locked", "Existing config password", label)
        } else if protected {
            ("Encrypted", "New config password", "Change password")
        } else if d["configEncrypted"] == false {
            ("Unencrypted", "New config password", "Set password")
        } else {
            return group.child(self.muted("Checking config encryption…"));
        };
        group = group.child(self.property("Config status", state));
        if locked && d["electronPassword"] == true {
            group = group.child(self.muted("Your previous LudyRudy app saved this password separately. Enter your existing config password once. Unlocking leaves rclone.conf and the previous app’s saved password unchanged."));
        }
        group = group.child(
            self.muted("LudyRudy keeps the password in your operating system’s credential store."),
        );
        let busy = self.pending.contains("setConfigPassword");
        let disabled = busy
            || self.value("config-password").trim().is_empty()
            || !self.data["prereqs"]["rclonePath"].is_string();
        group = group.child(
            row()
                .child(self.field("config-password", hint, true, cx))
                .child(
                    self.button("protect", action, true, cx, move |s, cx| {
                        if disabled || s.pending.contains("setConfigPassword") {
                            return;
                        }
                        let Some(password) = s.fields.remove("config-password") else {
                            return;
                        };
                        let intent = if locked { "unlock" } else { "change" };
                        s.error = None;
                        s.fields.remove("confirmRemoval");
                        s.invoke("setConfigPassword", json!([password, intent]), cx);
                    })
                    .when(disabled, |b| b.opacity(0.55).tab_stop(false)),
                ),
        );
        if protected && !locked {
            group = group.child(self.button(
                "remove-password",
                if self.fields.contains_key("confirmRemoval") {
                    "Confirm removal"
                } else {
                    "Remove encryption"
                },
                false,
                cx,
                |s, cx| {
                    if s.pending.contains("setConfigPassword") {
                        return;
                    }
                    if s.fields.remove("confirmRemoval").is_some() {
                        s.fields.remove("config-password");
                        s.error = None;
                        s.invoke("setConfigPassword", json!([null, "change"]), cx);
                    } else {
                        s.fields.insert("confirmRemoval".into(), String::new());
                    }
                },
            ));
        }
        group
    }
}
