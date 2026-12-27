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
    /// A path or URL setting. Save appears only while the text differs from the stored value.
    fn location(
        &self,
        key: &'static str,
        label: &'static str,
        placeholder: &str,
        choose: Option<&'static str>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        // --setting-input-width.
        const INPUT_WIDTH: f32 = 420.;
        let value = self.value(key);
        let stored = string(&self.data["settings"]["daemon"][key]);
        let busy = self.pending.contains("updateDaemon");
        let input = self
            .field(key, placeholder, false, cx)
            .aria_label(label)
            .font_family(MONO);
        let mut group = self.input_group(key, input).w(px(INPUT_WIDTH));
        if !value.is_empty() {
            group = group.child(self.inline_button(
                format!("clear-{key}"),
                "x",
                14.,
                format!("Clear {}", label.to_lowercase()),
                cx,
                move |s, cx| {
                    s.fields.insert(key.to_owned(), String::new());
                    s.invoke("updateDaemon", json!([{(key):""}]), cx)
                },
            ));
        }
        if value != stored {
            let save = Addon::new(
                format!("save-{key}"),
                format!("Save {}", label.to_lowercase()),
            )
            .text("Save")
            .primary()
            .enabled(!busy);
            group = group.child(self.addon(save, cx, move |s, cx| {
                let value = s.value(key).trim().to_owned();
                s.fields.insert(key.to_owned(), value.clone());
                s.invoke("updateDaemon", json!([{(key):value}]), cx)
            }));
        }
        if let Some(choose) = choose {
            let browse = Addon::new(format!("pick-{key}"), choose)
                .icon("folder-open")
                .text("Browse")
                .enabled(!busy);
            group = group.child(self.addon(browse, cx, move |s, cx| s.choose_path(key, cx)));
        }
        self.setting_row(label, group)
            .flex_wrap()
            .into_any_element()
    }
    fn binary_row(&self, label: &'static str, path: &str, chips: Vec<&Value>) -> AnyElement {
        let copy = div()
            .min_w_0()
            .child(bold(label).font_weight(FontWeight::BOLD))
            .child(self.secondary(path.to_owned()).font_family(MONO));
        let chips = chips
            .into_iter()
            .filter_map(Value::as_str)
            .map(|chip| self.chip(chip.to_owned()));
        self.setting_row(copy, row().flex_none().children(chips))
            .into_any_element()
    }
    fn rclone_updates(&self, cx: &mut Context<Self>) -> AnyElement {
        let d = &self.data["daemon"];
        let config = &self.data["settings"]["daemon"];
        let external = d["mode"] == "attached" || config["endpoint"] != "";
        let custom = config["binaryPath"] != "";
        let busy = self.pending.contains("updateRclone");
        let updated = self.answer("updateRclone")["version"].as_str();
        let help = if external {
            "Update rclone on the host running the external daemon.".to_owned()
        } else if custom {
            "Clear the custom binary path to use the copy managed by LudyRudy.".to_owned()
        } else if busy {
            "Downloading and verifying rclone…".to_owned()
        } else if d["state"] == "running" && d["binaryPath"] != self.data["prereqs"]["rclonePath"] {
            "Restart rclone when your transfers finish to use the configured version.".to_owned()
        } else if let Some(version) = updated {
            format!("rclone {version} is available for the next start.")
        } else {
            "Download the latest stable release for the next daemon start.".to_owned()
        };
        let label = if d["binarySource"] == "managed" || updated.is_some() {
            "Update rclone"
        } else {
            "Install rclone"
        };
        let copy = self.setting_copy(bold("rclone updates").font_weight(FontWeight::BOLD), help);
        let mut line = row().gap_4().flex_wrap().child(copy);
        if !external && !custom {
            line =
                line.child(
                    self.button_when(!busy, "update-rclone", label, false, cx, |s, cx| {
                        s.invoke("updateRclone", json!([]), cx)
                    }),
                );
        }
        line.into_any_element()
    }
    pub(super) fn daemon_preferences(&self, cx: &mut Context<Self>) -> Div {
        const CACHE_MODES: [&str; 4] = ["off", "minimal", "writes", "full"];
        let d = &self.data["daemon"];
        let prereqs = &self.data["prereqs"];
        let mut rows = vec![self.binary_row(
            "Configured rclone binary",
            prereqs["rclonePath"].as_str().unwrap_or("Binary not found"),
            vec![&prereqs["rcloneVersion"]],
        )];
        if d["state"] == "running" && d["mode"] == "managed" {
            rows.push(self.binary_row(
                "Running rclone binary",
                string(&d["binaryPath"]),
                vec![&d["binarySource"], &d["version"]],
            ));
        }
        rows.push(self.rclone_updates(cx));
        rows.push(self.location(
            "binaryPath",
            "Custom binary path",
            "Use managed rclone or system PATH",
            Some("Choose binary"),
            cx,
        ));
        rows.push(self.setting("daemon", "autoStart", "Auto-start daemon", cx));
        let selected = &self.data["settings"]["daemon"]["defaultVfsCacheMode"];
        let modes = self.segments().children(CACHE_MODES.map(|mode| {
            self.segment(
                format!("defaultVfsCacheMode-{mode}"),
                sentence(mode),
                *selected == mode,
                cx,
                move |s, cx| s.invoke("updateDaemon", json!([{"defaultVfsCacheMode":mode}]), cx),
            )
        }));
        rows.push(
            self.setting_row("Default VFS cache mode", modes)
                .into_any_element(),
        );
        rows.push(self.location(
            "defaultCacheDir",
            "Default cache directory",
            "Use the app cache directory",
            Some("Choose folder"),
            cx,
        ));
        rows.push(self.location(
            "endpoint",
            "External endpoint override",
            "Use the managed daemon",
            None,
            cx,
        ));
        let folders = [("config", "Config"), ("cache", "Cache"), ("data", "Data")];
        rows.push(
            row()
                .flex_wrap()
                .gap_3()
                .justify_between()
                .child(self.secondary("Restart rclone to apply daemon changes."))
                .child(row().children(folders.map(|(key, label)| {
                    self.quiet_button(
                        format!("open-{key}"),
                        Some("folder-open"),
                        label,
                        true,
                        cx,
                        move |s, cx| s.invoke("openPath", json!([key]), cx),
                    )
                    .aria_label(format!("Open {key} folder"))
                })))
                .into_any_element(),
        );
        let daemon = self.preferences("Daemon settings", None, rows);
        let encryption = self.config_encryption(cx);
        if d["requiresPassword"] == true {
            col().flex_none().child(encryption).child(daemon)
        } else {
            col().flex_none().child(daemon).child(encryption)
        }
    }

    fn config_encryption(&self, cx: &mut Context<Self>) -> Div {
        const HEADING: &str = "rclone.conf encryption";
        let d = &self.data["daemon"];
        if d["attached"] == true || self.data["settings"]["daemon"]["endpoint"] != "" {
            let note = self.secondary("Manage config encryption on the host running rclone.");
            return self.preferences(
                HEADING,
                Some(self.chip("External config")),
                vec![note.into_any_element()],
            );
        }
        let locked = d["requiresPassword"] == true;
        let protected = d["configEncrypted"] == true;
        let status = match (locked, d["configEncrypted"].as_bool()) {
            (true, _) => "Locked",
            (false, Some(true)) => "Encrypted",
            (false, Some(false)) => "Unencrypted",
            (false, None) => "Unknown",
        };
        let chip = Some(self.accent_chip(status, locked || protected));
        if let Some(error) = d["configError"].as_str() {
            let retry = self.command("refresh-encryption", "Retry", "refresh", json!([]), cx);
            return self.preferences(
                HEADING,
                chip,
                vec![
                    self.banner(error.to_owned(), true).into_any_element(),
                    row().child(retry).into_any_element(),
                ],
            );
        }
        if !locked && d["configEncrypted"].is_null() {
            let note = self.secondary("Checking config encryption…");
            return self.preferences(HEADING, chip, vec![note.into_any_element()]);
        }
        let mut rows = vec![
            self.secondary(
                "LudyRudy keeps the password in your operating system’s credential store.",
            )
            .into_any_element(),
        ];
        if locked && d["electronPassword"] == true {
            rows.push(self.secondary("Your previous LudyRudy app saved this password separately. Enter your existing config password once. Unlocking leaves rclone.conf and the previous app’s saved password unchanged.").into_any_element());
        }
        rows.push(self.password_row(locked, protected, cx));
        if protected && !locked {
            rows.push(self.remove_encryption(cx));
        }
        self.preferences(HEADING, chip, rows)
    }
    fn password_row(&self, locked: bool, protected: bool, cx: &mut Context<Self>) -> AnyElement {
        const INPUT_WIDTH: f32 = 420.;
        let (label, action) = if locked && self.data["daemon"]["error"].is_string() {
            ("Existing config password", "Unlock and start")
        } else if locked {
            ("Existing config password", "Unlock config")
        } else if protected {
            ("New config password", "Change password")
        } else {
            ("New config password", "Set password")
        };
        let ready = !self.pending.contains("setConfigPassword")
            && !self.value("config-password").trim().is_empty()
            && self.data["prereqs"]["rclonePath"].is_string();
        let submit = Addon::new("protect", action)
            .text(action)
            .primary()
            .enabled(ready);
        let group = self
            .secret_group("config-password", label, "", cx)
            .w(px(INPUT_WIDTH))
            .child(self.addon(submit, cx, move |s, cx| {
                let Some(password) = s.fields.remove("config-password") else {
                    return;
                };
                let intent = if locked { "unlock" } else { "change" };
                s.error = None;
                s.fields.remove("confirmRemoval");
                s.invoke("setConfigPassword", json!([password, intent]), cx);
            }));
        self.setting_row(label, group)
            .flex_wrap()
            .into_any_element()
    }
    fn remove_encryption(&self, cx: &mut Context<Self>) -> AnyElement {
        const LABEL: &str = "Remove encryption";
        let t = self.theme;
        let idle = !self.pending.contains("setConfigPassword");
        if !self.fields.contains_key("confirmRemoval") {
            return row()
                .child(
                    self.bare_button(
                        "remove-password",
                        LABEL,
                        t.danger_tint(),
                        cx,
                        move |s, _| {
                            if idle {
                                s.fields.insert("confirmRemoval".into(), String::new());
                            }
                        },
                    )
                    .h(px(32.))
                    .px_3()
                    .when(!idle, |d| d.opacity(DISABLED_OPACITY).cursor_default())
                    .child(LABEL),
                )
                .into_any_element();
        }
        self.banner("Remove password protection from rclone.conf?", false)
            .flex()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(
                self.button_when(idle, "keep-password", "Cancel", false, cx, |s, _| {
                    s.fields.remove("confirmRemoval");
                }),
            )
            .child(
                self.button_when(idle, "confirm-removal", LABEL, false, cx, |s, cx| {
                    s.fields.remove("confirmRemoval");
                    s.fields.remove("config-password");
                    s.error = None;
                    s.invoke("setConfigPassword", json!([null, "change"]), cx);
                })
                .bg(t.red.opacity(0.16))
                .border_color(t.red.opacity(0.45))
                .text_color(t.red_light),
            )
            .into_any_element()
    }
}
