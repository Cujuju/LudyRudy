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
        if d["attached"] != true && !self.demo {
            let (hint, action) = if d["requiresPassword"] == true {
                ("Existing config password", "Unlock and start")
            } else {
                ("New config password", "Set password")
            };
            group = group.child(bold("rclone.conf encryption")).child(
                row()
                    .child(self.field("password", hint, true, cx))
                    .child(self.button("protect", action, true, cx, |s, cx| {
                        s.invoke("setConfigPassword", json!([s.value("password")]), cx)
                    })),
            );
            if d["configEncrypted"] == true {
                group = group.child(self.button(
                    "remove-password",
                    if self.view["confirmRemoval"] == true {
                        "Confirm removal"
                    } else {
                        "Remove encryption"
                    },
                    false,
                    cx,
                    |s, cx| {
                        if s.view["confirmRemoval"] == true {
                            s.invoke("setConfigPassword", json!([null]), cx);
                        }
                        s.view["confirmRemoval"] = json!(s.view["confirmRemoval"] != true);
                    },
                ));
            }
        }
        group
    }
}
