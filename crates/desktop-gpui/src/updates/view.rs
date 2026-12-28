use super::*;
const CHANNELS: &[(&str, &str)] = &[("stable", "Stable"), ("nightly", "Nightly")];
const MODES: &[(&str, &str)] = &[
    ("off", "Off"),
    ("now", "Right away"),
    ("scheduled", "At a set time"),
    ("restart", "Next restart"),
];

impl Desktop {
    fn update_row(
        &self,
        label: impl Into<SharedString>,
        help: impl Into<SharedString>,
        actions: impl IntoElement,
    ) -> Div {
        row()
            .flex_wrap()
            .gap_4()
            .justify_between()
            .child(self.setting_copy(div().child(label.into()), help))
            .child(actions)
    }
    fn update_choices(
        &self,
        key: &'static str,
        label: &'static str,
        options: &[(&'static str, &'static str)],
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let current = &self.data["settings"]["updates"][key];
        self.segments()
            .id(key)
            .role(Role::Group)
            .aria_label(label)
            .children(options.iter().map(|&(v, name)| {
                self.segment(
                    format!("{key}-{v}"),
                    name,
                    current == v,
                    cx,
                    move |s, cx| s.invoke("updateUpdates", json!([{(key):v}]), cx),
                )
                .role(Role::RadioButton)
                .aria_toggled((current == v).into())
            }))
    }
    fn save_time(&mut self, cx: &mut Context<Self>) {
        let Some(minute) = minute(self.value("update-time")) else {
            self.error = Some("Enter a local time in HH:MM format.".into());
            cx.notify();
            return;
        };
        if self.data["settings"]["updates"]["installMinute"] != minute {
            self.invoke("updateUpdates", json!([{"installMinute":minute}]), cx);
        }
    }
    pub(crate) fn update_preferences(&mut self, cx: &mut Context<Self>) -> Div {
        let cfg = &self.data["settings"]["updates"];
        let checked = cfg["autoCheck"] == true;
        let mode = string(&cfg["autoInstall"]);
        let help = match mode {
            "now" => "Download when found, then restart and install. rclone restarts with the app.",
            "scheduled" => "Download when found, then restart and install at this time.",
            "restart" => {
                "Download when found, then install the next time you quit or restart the app."
            }
            _ => "Download and install updates yourself, below.",
        };
        let channel = self.update_choices("channel", "Update channel", CHANNELS, cx);
        let install = self.update_choices("autoInstall", "Install automatically", MODES, cx);
        let automatic = self
            .toggle("autoCheck", "Check automatically", checked)
            .on_click(cx.listener(move |s, _, _, cx| {
                s.invoke("updateUpdates", json!([{"autoCheck":!checked}]), cx);
            }));
        let mut rows = vec![
            self.update_row(
                "Channel",
                "Nightly gets the latest changes; stable gets tested ones. Switching to stable never downgrades: you stay on this version until stable passes it.",
                channel,
            ),
            self.update_row(
                "Check automatically",
                "Check after launch and every few hours, and notify when an update is found.",
                automatic,
            ),
            self.update_row("Install automatically", help, install),
        ];
        if mode == "scheduled" {
            let current = cfg["installMinute"].as_u64().unwrap_or_default();
            self.fields
                .entry("update-time".into())
                .or_insert_with(|| time(current));
            let input = self
                .field("update-time", "HH:MM", false, cx)
                .aria_label("Install at")
                .on_key_down(cx.listener(|s, event: &gpui::KeyDownEvent, _, cx| {
                    if event.keystroke.key == "enter" {
                        s.save_time(cx);
                        cx.stop_propagation();
                    }
                }));
            let mut actions = row().child(div().w(px(88.)).child(input));
            if minute(self.value("update-time")).map(u64::from) != Some(current) {
                actions = actions.child(self.button(
                    "update-clock",
                    "Save time",
                    false,
                    cx,
                    Self::save_time,
                ));
            }
            rows.push(
                self.update_row(
                    "Install at",
                    "Local time, on any day an update is waiting.",
                    actions,
                )
                .pl_4(),
            );
        }
        let actions = match self.can_update() {
            Ok(()) => self.update_actions(cx),
            Err(message) => self.secondary(message),
        };
        rows.push(self.update_row(
            format!("Version {VERSION}"),
            "Updates are verified against this app's signing key before they install.",
            actions,
        ));
        let rows = rows
            .into_iter()
            .map(IntoElement::into_any_element)
            .collect();
        self.preferences("Updates", None, rows)
    }
    fn update_actions(&self, cx: &mut Context<Self>) -> Div {
        let mut panel = row().flex_wrap().justify_end();
        match &self.updates.state {
            State::Checking => panel.child("Checking…"),
            State::Available(update) => panel.child(
                row()
                    .child(format!("Version {} is available.", update.label()))
                    .child(self.button(
                        "download-update",
                        "Download",
                        true,
                        cx,
                        Self::download_update,
                    )),
            ),
            State::Downloading(label, p) => panel.child(format!(
                "Downloading {label}… {}%",
                p.load(Ordering::Relaxed)
            )),
            State::Ready(label, _) => {
                let cfg = &self.data["settings"]["updates"];
                let when = match string(&cfg["autoInstall"]) {
                    "scheduled" => format!(
                        " It installs at {}.",
                        time(cfg["installMinute"].as_u64().unwrap_or_default())
                    ),
                    "restart" => " It installs when you quit.".into(),
                    _ => String::new(),
                };
                panel.child(
                    row()
                        .flex_wrap()
                        .child(format!("Version {label} is downloaded and verified.{when}"))
                        .child(self.button(
                            "apply-update",
                            "Restart and install",
                            true,
                            cx,
                            |s, cx| s.finish(true, true, cx),
                        )),
                )
            }
            state => {
                match state {
                    State::Failed(e) => {
                        panel = panel.child(div().text_color(self.theme.red_light).child(e.clone()))
                    }
                    State::Current(t) => panel = panel.child(format!("Up to date · checked {t}")),
                    _ => {}
                }
                panel.child(self.button(
                    "check-updates",
                    "Check for updates",
                    false,
                    cx,
                    Self::check_updates,
                ))
            }
        }
    }
}

#[gpui::test]
fn scheduled_editor_loads_the_profile_time(cx: &mut gpui::TestAppContext) {
    let (app, cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s,cx|{
        s.page="Settings";
        s.section="Updates";
        s.data["settings"]["updates"]=json!({"autoInstall":"scheduled","installMinute":455,"autoCheck":true,"channel":"stable"});
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.update(cx, |s, cx| {
        assert_eq!(s.value("update-time"), "07:35");
        s.fields.insert("update-time".into(), "25:15".into());
        s.save_time(cx);
        assert!(s.error.is_some());
        assert!(!s.pending.contains("updateUpdates"));
    });
}
