use super::*;
use catalog::MOUNT;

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
            let cache = self.data["settings"]["daemon"]["defaultVfsCacheMode"]
                .as_str()
                .unwrap_or("off");
            profile = json!({"name":remote,"remote":remote,"vfsCacheMode":cache});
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
        if self.data["daemon"]["mode"] == "managed"
            && self.data["daemon"]["hostPlatform"] == "win32"
        {
            self.invoke("unusedDriveLetters", json!([]), cx);
        }
    }
    pub(super) fn remote_select(&self, key: &str, label: &str, cx: &mut Context<Self>) -> Div {
        let mut choices: Vec<(String, String)> = list(&self.data["remotes"])
            .iter()
            .map(|r| {
                let name = text(&r["name"]);
                let label = if r["isCrypt"] == true {
                    format!("{name} (encrypted)")
                } else {
                    name.clone()
                };
                (name, label)
            })
            .collect();
        let selected = self.value(key);
        if !selected.is_empty() && !choices.iter().any(|(id, _)| id == selected) {
            choices.push((selected.into(), format!("{selected} (unavailable)")));
        }
        self.dropdown(key, label, choices, cx)
    }
    fn advanced_options(&self, cx: &mut Context<Self>) -> Div {
        let platform = &self.data["daemon"]["hostPlatform"];
        let mut body = col().child(self.button(
            "add-option",
            "Add a mount or VFS option…",
            false,
            cx,
            |s, _| {
                s.view["dropdown"] = if s.view["dropdown"] == "advanced" {
                    Value::Null
                } else {
                    json!("advanced")
                };
            },
        ));
        if self.view["dropdown"] == "advanced" {
            let mut menu = col()
                .id("advanced-options")
                .gap_1()
                .max_h(px(220.))
                .overflow_y_scroll();
            for option in options() {
                let flag = text(&option["flag"]);
                if self.fields.contains_key(&flag)
                    || !(option["platforms"] == "all"
                        || list(&option["platforms"]).contains(platform))
                {
                    continue;
                }
                menu = menu.child(self.button(
                    format!("add-{flag}"),
                    format!("{flag} — {}", string(&option["description"])),
                    false,
                    cx,
                    move |s, _| {
                        let initial = match string(&option["type"]) {
                            "bool" | "tristate" => "true".into(),
                            "int" if option["format"] == "id" => String::new(),
                            _ => text(&option["defaultValue"]),
                        };
                        s.fields.insert(flag.clone(), initial);
                        s.view["dropdown"] = Value::Null;
                    },
                ));
            }
            body = body.child(menu);
        }
        for option in options() {
            let flag = text(&option["flag"]);
            if !self.fields.contains_key(&flag) {
                continue;
            }
            let input = if matches!(string(&option["type"]), "bool" | "tristate") {
                self.switch(flag.clone(), flag.clone(), cx)
            } else {
                col().gap_1().child(flag.clone()).child(self.field(
                    &flag,
                    string(&option["defaultValue"]),
                    false,
                    cx,
                ))
            };
            body = body.child(row().child(input.flex_1()).child(self.button(
                format!("remove-{flag}"),
                "×",
                false,
                cx,
                move |s, _| {
                    s.fields.remove(&flag);
                },
            )));
        }
        body
    }
    fn preset(
        &self,
        key: &'static str,
        label: &'static str,
        group: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        let options = list(&MOUNT[group])
            .iter()
            .map(|o| (text(&o["value"]), text(&o["label"])))
            .collect();
        col()
            .gap_1()
            .child(self.dropdown(key, label, options, cx))
            .child(self.field(key, "Custom…", false, cx))
    }
    pub(crate) fn mount_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        let daemon = &self.data["daemon"];
        let managed = daemon["mode"] == "managed";
        let win = daemon["hostPlatform"] == "win32"
            || (managed && daemon["hostPlatform"].is_null() && cfg!(windows));
        let mut body = col()
            .child(self.muted("Connect a remote folder to a local drive."))
            .child(self.labeled("name", "Profile name", "", cx))
            .child(self.remote_select("remote", "Remote", cx))
            .child(self.remote_path("remote", "remotePath", "Remote subfolder", cx));
        let mut point = row().child(div().flex_1().child(self.field(
            "mountPoint",
            if win {
                r"e.g. X:\ or C:\Mounts\vault"
            } else {
                "e.g. /mnt/vault"
            },
            false,
            cx,
        )));
        if managed && win && daemon["state"] == "running" {
            let drives = list(self.answer("unusedDriveLetters"))
                .iter()
                .map(|d| (text(d), string(d).trim_end_matches('\\').into()))
                .collect();
            point = point.child(div().w(px(100.)).child(self.dropdown(
                "mountPoint",
                "Drive",
                drives,
                cx,
            )));
        }
        if managed {
            point = point.child(self.browse_local("mountPoint", cx));
        }
        let modes = capabilities::mount_types(&self.data, self.value("mountType"));
        body = body
            .child(col().gap_1().child("Mount point").child(point))
            .child(self.muted(if daemon["hostPlatform"].is_null() {
                "Connect to rclone to verify changes to the mount point."
            } else if managed {
                "Path on this computer"
            } else {
                "Path on the attached daemon host"
            }))
            .child(
                row()
                    .justify_between()
                    .child("VFS cache mode")
                    .child(self.choices("vfsCacheMode", &["off", "minimal", "writes", "full"], cx)),
            )
            .child(
                row()
                    .items_start()
                    .child(
                        self.preset("vfsCacheMaxSize", "Cache max size", "size", cx)
                            .flex_1(),
                    )
                    .child(
                        self.preset("vfsCacheMaxAge", "Cache max age", "age", cx)
                            .flex_1(),
                    ),
            )
            .child(self.switch("readOnly", "Read-only", cx))
            .child(self.switch("autoMount", "Mount at daemon startup", cx))
            .child(self.dropdown_with_availability(
                "mountType",
                "Mount type",
                modes,
                |kind| !daemon["mountTypes"].is_array() || mount_type_available(&self.data, kind),
                cx,
            ))
            .child(self.advanced_options(cx))
            .child(self.labeled(
                "extraFlags",
                "Raw FUSE / WinFsp flags",
                "One flag per line",
                cx,
            ));
        self.editor(
            if self.value("id").is_empty() {
                "New mount profile"
            } else {
                "Edit mount profile"
            },
            body,
            "Save profile",
            cx,
            |s, cx| match draft(s) {
                Ok(profile) => s.invoke("saveMountProfile", json!([profile]), cx),
                Err(error) => s.error = Some(error),
            },
        )
    }
}
