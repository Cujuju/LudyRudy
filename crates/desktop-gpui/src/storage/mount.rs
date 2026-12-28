use super::*;
use crate::dashboard::daemon_host;
use catalog::MOUNT;

// --provider-icon-sm and --flag-input-width.
const SELECT_ICON: f32 = 14.;
const FLAG_INPUT_WIDTH: f32 = 144.;

fn options() -> &'static [Value] {
    list(&MOUNT["options"])
}
fn group(option: &Value) -> &'static str {
    if option["group"] == "mount" {
        "mountOpts"
    } else {
        "vfsOpts"
    }
}
fn draft(s: &Desktop) -> Result<Value, String> {
    if s.value("id").is_empty() {
        if s.data["daemon"]["state"] != "running" || s.value("remote").is_empty() {
            return Err("Connect to rclone and choose a remote.".into());
        }
        if s.data["daemon"]["mountTypes"].is_array()
            && !mount_type_available(&s.data, s.value("mountType"))
        {
            return Err(
                "This mount type is unavailable. Check the daemon and mount backend.".into(),
            );
        }
    }
    let mut profile = json!({"name":s.value("name").trim(),"extraFlags":lines(s.value("extraFlags")),"mountOpts":{},"vfsOpts":{}});
    for key in [
        "remote",
        "remotePath",
        "mountPoint",
        "vfsCacheMode",
        "vfsCacheMaxSize",
        "vfsCacheMaxAge",
    ] {
        profile[key] = json!(s.value(key));
    }
    for key in ["id", "mountType"] {
        if !s.value(key).is_empty() {
            profile[key] = json!(s.value(key));
        }
    }
    for key in ["readOnly", "autoMount"] {
        profile[key] = json!(s.value(key) == "true");
    }
    for option in options() {
        let flag = string(&option["flag"]);
        let Some(value) = s.fields.get(flag) else {
            continue;
        };
        let field = string(&option["key"]);
        profile[group(option)][field] = match string(&option["type"]) {
            "bool" => json!(value == "true"),
            "int" if option["format"] != "octal" => json!(
                value
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid value for {flag}."))?
            ),
            _ => json!(value),
        };
    }
    Ok(profile)
}
impl Desktop {
    pub(crate) fn open_mount(&mut self, remote: &str, mut profile: Value, cx: &mut Context<Self>) {
        if profile.is_null() {
            let source = if remote.is_empty() {
                string(&self.data["remotes"][0]["name"])
            } else {
                remote
            };
            let cache = self.data["settings"]["daemon"]["defaultVfsCacheMode"]
                .as_str()
                .unwrap_or("off");
            profile = json!({"name":remote,"remote":source,"vfsCacheMode":cache});
            if let Some(kind) = capabilities::default_mount_type(&self.data) {
                profile["mountType"] = json!(kind);
            }
        }
        self.edit_panel("saveMountProfile", profile.clone());
        for option in options() {
            let value = &profile[group(option)][string(&option["key"])];
            if !value.is_null() {
                self.fields.insert(text(&option["flag"]), text(value));
            }
        }
        self.fields.insert(
            "extraFlags".into(),
            list(&profile["extraFlags"])
                .iter()
                .map(string)
                .collect::<Vec<_>>()
                .join("\n"),
        );
        if !list(&profile["extraFlags"]).is_empty() {
            self.view["details"] = json!({"rawFlags":true});
        }
        if self.data["daemon"]["mode"] == "managed"
            && self.data["daemon"]["hostPlatform"] == "win32"
        {
            self.invoke("unusedDriveLetters", json!([]), cx);
        }
    }
    /// A remote picker with the chosen provider's icon beside it.
    pub(super) fn remote_select(
        &self,
        key: &str,
        label: &'static str,
        placeholder: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        let remotes = list(&self.data["remotes"]);
        // A remote cannot be its own target.
        let edited = (self.panel == Some("updateRemote")).then(|| self.value("name"));
        let mut choices: Vec<_> = remotes
            .iter()
            .filter(|r| r["name"].as_str() != edited)
            .map(|r| {
                let name = string(&r["name"]);
                let label = if r["isCrypt"] == true {
                    format!("{name} (encrypted)")
                } else {
                    name.to_owned()
                };
                Choice::new(name, label)
            })
            .collect();
        let selected = self.value(key);
        if !selected.is_empty() && !choices.iter().any(|c| c.value == selected) {
            choices.push(Choice::new(selected, format!("{selected} (unavailable)")));
        }
        let kind = remotes
            .iter()
            .find(|r| r["name"] == selected)
            .map(|r| self.logo(string(&r["type"]), SELECT_ICON));
        self.form_field(label).child(
            row()
                .children(kind)
                .child(div().min_w_0().flex_1().child(self.dropdown(
                    key,
                    label,
                    placeholder,
                    choices,
                    cx,
                ))),
        )
    }
    fn option_row(&self, option: &'static Value, cx: &mut Context<Self>) -> Div {
        let flag = string(&option["flag"]);
        let input = match string(&option["type"]) {
            "bool" => {
                let on = self.value(flag) == "true";
                self.toggle(format!("switch-{flag}"), flag, on)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.fields.insert(flag.into(), (!on).to_string());
                        cx.notify()
                    }))
                    .into_any_element()
            }
            "tristate" => self
                .choices(flag, &["true", "false"], cx)
                .into_any_element(),
            _ => div()
                .w(px(FLAG_INPUT_WIDTH))
                .flex()
                .child(
                    self.named_field(flag, &text(&option["defaultValue"]), false, flag, cx)
                        .font_family(MONO),
                )
                .into_any_element(),
        };
        row()
            .justify_between()
            .child(
                div()
                    .min_w_0()
                    .child(div().font_family(MONO).child(flag))
                    .child(
                        self.hint(string(&option["description"]))
                            .text_color(self.theme.secondary),
                    ),
            )
            .child(
                row().flex_none().child(input).child(
                    self.icon_only(
                        format!("remove-{flag}"),
                        "x",
                        format!("Remove {flag}"),
                        cx,
                        move |s, _| {
                            s.fields.remove(flag);
                        },
                    )
                    .size(px(32.)),
                ),
            )
    }
    fn advanced_options(&self, cx: &mut Context<Self>) -> Div {
        let platform = &self.data["daemon"]["hostPlatform"];
        let choices = options()
            .iter()
            .filter_map(|option| {
                let flag = string(&option["flag"]);
                let active = self.fields.contains_key(flag);
                let supported =
                    option["platforms"] == "all" || list(&option["platforms"]).contains(platform);
                (active || supported).then(|| {
                    let group = if option["group"] == "mount" {
                        "Mount"
                    } else {
                        "VFS"
                    };
                    let help = string(&option["description"]);
                    let mut choice = Choice::new(flag, format!("{group} · {flag} — {help}"));
                    choice.enabled = !active;
                    choice
                })
            })
            .collect();
        self.form_field("Advanced options")
            .child(self.select(
                "advanced",
                "Advanced options",
                Chosen {
                    value: "",
                    placeholder: "Add a mount or VFS option…",
                },
                choices,
                cx,
                |s, flag, _| {
                    let Some(option) = options().iter().find(|o| o["flag"] == flag) else {
                        return;
                    };
                    let initial = match string(&option["type"]) {
                        "bool" | "tristate" => "true".into(),
                        "int" if option["format"] == "id" => String::new(),
                        _ => text(&option["defaultValue"]),
                    };
                    s.fields.insert(flag.into(), initial);
                },
            ))
            .children(
                options()
                    .iter()
                    .filter(|o| self.fields.contains_key(string(&o["flag"])))
                    .map(|o| self.option_row(o, cx)),
            )
    }
    /// Preset values plus "Custom…", which reveals a free-form input.
    fn preset(
        &self,
        key: &'static str,
        label: &'static str,
        group: &str,
        example: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        const CUSTOM: &str = "custom";
        let presets = list(&MOUNT[group]);
        let value = self.value(key);
        let custom = self.view["custom"][key] == true
            || !presets.iter().any(|preset| preset["value"] == value);
        let mut choices: Vec<_> = presets
            .iter()
            .map(|o| Choice::new(string(&o["value"]), string(&o["label"])))
            .collect();
        choices.push(Choice::new(CUSTOM, "Custom…"));
        self.form_field(label)
            .child(self.select(
                key,
                label,
                if custom { CUSTOM } else { value },
                choices,
                cx,
                move |s, value, _| {
                    let custom = value == CUSTOM;
                    if !s.view["custom"].is_object() {
                        s.view["custom"] = json!({});
                    }
                    s.view["custom"][key] = json!(custom);
                    let value = if custom { "" } else { value };
                    s.fields.insert(key.into(), value.into());
                },
            ))
            .when(custom, |d| {
                d.child(self.named_field(
                    key,
                    example,
                    false,
                    &format!("Custom {}", label.to_lowercase()),
                    cx,
                ))
            })
    }
    fn mount_point(&self, cx: &mut Context<Self>) -> Div {
        let daemon = &self.data["daemon"];
        let managed = daemon["mode"] == "managed";
        let platform = &daemon["hostPlatform"];
        let hint = if platform == "win32" {
            r"e.g. X:\ or C:\Mounts\vault"
        } else if platform.is_null() {
            ""
        } else {
            "e.g. /mnt/vault"
        };
        let input = self
            .named_field("mountPoint", hint, false, "Mount point", cx)
            .font_family(MONO);
        let mut group = self.input_group("mountPoint", input);
        if managed && platform == "win32" {
            let t = self.theme;
            let current = self.value("mountPoint").to_uppercase();
            let letter = current.trim_end_matches(['\\', '/']);
            let is_drive = letter.len() == 2 && letter.ends_with(':');
            let mut drives: Vec<_> = list(self.answer("unusedDriveLetters"))
                .iter()
                .map(|d| string(d).trim_end_matches('\\').to_owned())
                .collect();
            if is_drive && !drives.iter().any(|d| d == letter) {
                drives.push(letter.to_owned());
                drives.sort();
            }
            let choices = drives
                .into_iter()
                .map(|d| Choice::new(d.clone(), d))
                .collect();
            group = group.child(
                div().flex_none().child(
                    self.select(
                        "driveLetter",
                        "Drive letter",
                        Chosen {
                            value: if is_drive { letter } else { "" },
                            placeholder: "Drive",
                        },
                        choices,
                        cx,
                        |s, drive, _| {
                            s.fields.insert("mountPoint".into(), format!("{drive}\\"));
                        },
                    )
                    .trigger(move |text, _| {
                        row()
                            .debug_selector(|| "select-driveLetter".into())
                            .h(px(INNER_HEIGHT))
                            .pl(px(10.))
                            .pr_2()
                            .border_l_1()
                            .border_color(t.border)
                            .bg(t.raised)
                            .hover(move |d| d.bg(t.hover))
                            .child(div().when(!is_drive, |d| d.italic()).child(text))
                            .child(icon("chevron-down", 14., t.secondary))
                    }),
                ),
            );
        }
        if managed {
            group = group.child(self.browse_local("mountPoint", "Choose folder", cx));
        }
        self.form_field("Mount point")
            .child(group)
            .child(self.hint(if platform.is_null() {
                "Connect to rclone to verify the mount host.".to_owned()
            } else {
                format!("Path on {}", daemon_host(daemon))
            }))
    }
    pub(crate) fn mount_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let daemon = &self.data["daemon"];
        let saved = !self.value("id").is_empty();
        let kind = self.value("mountType");
        let types_known = daemon["mountTypes"].is_array();
        let ready = !self.value("remote").is_empty()
            && !daemon["hostPlatform"].is_null()
            && (saved
                || daemon["state"] == "running"
                    && (!types_known || mount_type_available(&self.data, kind)));
        let modes = capabilities::mount_types(&self.data, kind)
            .into_iter()
            .map(|(value, label)| Choice {
                enabled: !types_known || mount_type_available(&self.data, &value),
                value,
                label,
            })
            .collect();
        let body = col()
            .child(self.labeled("name", "Profile name", "", cx))
            .child(self.remote_select("remote", "Remote", "Select a remote", cx))
            .child(self.remote_path("remote", "remotePath", "Remote subfolder", cx))
            .child(self.mount_point(cx))
            .child(
                row()
                    .justify_between()
                    .child("VFS cache mode")
                    .child(self.choices("vfsCacheMode", &["off", "minimal", "writes", "full"], cx)),
            )
            .child(
                row()
                    .gap_3()
                    .items_start()
                    .child(
                        self.preset("vfsCacheMaxSize", "Cache max size", "size", "e.g. 10G", cx)
                            .flex_1(),
                    )
                    .child(
                        self.preset("vfsCacheMaxAge", "Cache max age", "age", "e.g. 24h", cx)
                            .flex_1(),
                    ),
            )
            .child(self.switch("readOnly", "Read-only", cx))
            .child(self.switch("autoMount", "Mount at daemon startup", cx))
            .child(self.form_field("Mount type").child(self.dropdown(
                "mountType",
                "Mount type",
                "",
                modes,
                cx,
            )))
            .child(self.advanced_options(cx))
            .child(
                self.disclosure("rawFlags", "Raw FUSE / WinFsp flags", cx, |cx| {
                    self.labeled("extraFlags", "Extra flags", "One flag per line", cx)
                }),
            );
        self.editor(
            if saved {
                "Edit mount profile"
            } else {
                "New mount profile"
            },
            "Connect a remote folder to a local drive.",
            body,
            "Save profile",
            ready,
            cx,
            |s, cx| match draft(s) {
                Ok(profile) => s.invoke("saveMountProfile", json!([profile]), cx),
                Err(error) => s.error = Some(error),
            },
        )
    }
}
