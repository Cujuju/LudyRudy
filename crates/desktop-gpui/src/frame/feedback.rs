use super::*;

pub(super) fn sources(page: &str) -> &'static [(&'static str, &'static str)] {
    const REMOTES: (&str, &str) = ("remotes", "Remote list");
    const MOUNTS: (&str, &str) = ("mounts", "Mounted drives");
    const STATS: (&str, &str) = ("stats", "Transfer stats");
    const LIMIT: (&str, &str) = ("bandwidth", "Bandwidth limit");
    match page {
        "Dashboard" => &[REMOTES, MOUNTS, STATS, LIMIT],
        "Browser" => &[REMOTES],
        "Storage" => &[REMOTES, MOUNTS],
        "Transfers" => &[STATS, LIMIT],
        _ => &[],
    }
}

impl Desktop {
    pub(super) fn feedback(&mut self, mut content: Div, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let banner = || {
            row()
                .rounded_sm()
                .px_3()
                .py_2()
                .justify_between()
                .border_1()
                .flex_none()
        };
        let error = |id: &'static str| {
            banner()
                .id(id)
                .role(Role::Alert)
                .bg(t.red.opacity(0.16))
                .border_color(t.red.opacity(0.45))
                .text_color(t.red_light)
        };
        if let Some(issue) = self.data["settingsProblem"].as_str() {
            content = content.child(
                error("profile-error")
                    .child(div().flex_1().child(issue.to_owned()))
                    .child(self.command(
                        "profile-location",
                        "Open data folder",
                        "openPath",
                        json!(["data"]),
                        cx,
                    )),
            );
        }
        let daemon = self.data["daemon"]["error"].as_str();
        if daemon.is_none() {
            self.view["dismissedDaemon"] = Value::Null;
        }
        let visible = daemon.filter(|e| self.view["dismissedDaemon"] != *e);
        if let Some(message) = self.error.as_deref().or(visible) {
            let daemon_message = daemon == Some(message);
            let locked = self.data["daemon"]["requiresPassword"] == true;
            content = content.child(
                error("operation-error")
                    .child(div().flex_1().child(message.to_owned()))
                    .when(
                        locked && (self.page != "Settings" || self.section != "Daemon & Security"),
                        |d| {
                            d.child(self.button(
                                "unlock-config",
                                "Unlock config",
                                true,
                                cx,
                                |s, cx| {
                                    s.navigate("Settings", cx);
                                    s.section = "Daemon & Security";
                                },
                            ))
                        },
                    )
                    .child(
                        self.button("dismiss-error", "Dismiss", false, cx, move |s, _| {
                            s.error = None;
                            if daemon_message {
                                s.view["dismissedDaemon"] = s.data["daemon"]["error"].clone();
                            }
                        }),
                    ),
            );
        }
        let mut notices = col().gap_1().flex_1();
        let mut stale = false;
        for &(source, label) in sources(self.page) {
            if let Some(reason) = self.data["stale"][source].as_str() {
                stale = true;
                notices = notices.child(format!("{label} may be out of date. {reason}"));
            }
        }
        if stale {
            content = content.child(
                banner()
                    .id("stale-warning")
                    .role(Role::Status)
                    .bg(t.amber.opacity(0.13))
                    .border_color(t.amber.opacity(0.38))
                    .child(notices)
                    .child(self.command("retry-inventory", "Retry", "refresh", json!([]), cx)),
            );
        }
        content
    }
}
