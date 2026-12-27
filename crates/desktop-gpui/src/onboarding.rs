mod steps;
use super::*;
use crate::storage::controls::text;
use steps::{Action, Step, StepState, steps};

// 68ch and 72ch: Segoe UI's zero is 7px wide at 13px.
const DETAIL_WIDTH: f32 = 68. * 7.;
const INTRO_WIDTH: f32 = 72. * 7.;
const MARKER: f32 = 24.;
const EDGE: f32 = 3.;

impl Desktop {
    pub(crate) fn setup_guide(&self, cx: &mut Context<Self>) -> Option<Div> {
        let t = self.theme;
        let steps = steps(&self.data)?;
        let dismissable = !list(&self.data["remotes"]).is_empty();
        if dismissable && self.view["guideDismissed"] == true {
            return None;
        }
        let trailing = row()
            .child(self.secondary(if dismissable {
                "Create a mount or browse files"
            } else {
                "Connect a remote to begin"
            }))
            .when(dismissable, |d| {
                d.child(self.text_button("dismiss-guide", "Dismiss", cx, |s, _| {
                    s.view["guideDismissed"] = json!(true)
                }))
            });
        let last = steps.len() - 1;
        let steps = steps.into_iter().enumerate().map(|(i, step)| {
            self.setup_step(i, step, cx)
                .when(i < last, |d| d.border_b_1())
        });
        Some(
            self.card()
                .flex_none()
                .overflow_hidden()
                .child(self.section_header("Get started with LudyRudy")
                    .py_2().child(trailing))
                .child(
                    div()
                        .px_4()
                        .py_3()
                        .border_b_1()
                        .border_color(t.border)
                        .child(self.secondary("LudyRudy runs a local rclone engine in the background to connect cloud accounts, encrypt vaults, and mount them as drives.").max_w(px(INTRO_WIDTH))),
                )
                .children(steps),
        )
    }

    fn setup_step(&self, index: usize, step: Step, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let transparent = gpui::transparent_black();
        let (edge, fill, ink, marker_fill, marker_border) = match step.state {
            StepState::Done => (
                transparent,
                transparent,
                t.green,
                t.green.opacity(GREEN_SUBTLE),
                t.green.opacity(GREEN_BORDER),
            ),
            StepState::Current => (
                t.accent_light,
                t.sunken,
                t.accent_light,
                t.accent.opacity(ACCENT_SUBTLE),
                t.accent.opacity(ACCENT_BORDER),
            ),
            StepState::Attention => (
                t.amber,
                t.amber.opacity(AMBER_SUBTLE),
                t.amber,
                t.amber.opacity(AMBER_SUBTLE),
                t.amber.opacity(AMBER_BORDER),
            ),
            StepState::Upcoming => (
                transparent,
                transparent,
                t.secondary,
                t.raised,
                t.border_strong,
            ),
        };
        let marker = row()
            .justify_center()
            .flex_none()
            .size(px(MARKER))
            .rounded_full()
            .border_1()
            .border_color(marker_border)
            .bg(marker_fill)
            .text_color(ink)
            .text_size(px(11.))
            .font_weight(FontWeight::BOLD)
            .map(|d| match step.state {
                StepState::Done => d.child(icon("check", 14., ink)),
                _ => d.child((index + 1).to_string()),
            });
        let primary = matches!(step.state, StepState::Current | StepState::Attention);
        row()
            .relative()
            .gap_3()
            .px_4()
            .pl(px(16. + EDGE))
            .py_3()
            .border_color(t.border)
            .bg(fill)
            .child(
                div()
                    .absolute()
                    .left_0()
                    .top_0()
                    .bottom_0()
                    .w(px(EDGE))
                    .bg(edge),
            )
            .child(marker)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(2.))
                    .child(
                        div()
                            .min_h(px(LINE))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(step.title),
                    )
                    .child(self.secondary(step.detail).max_w(px(DETAIL_WIDTH))),
            )
            .when_some(step.action, |d, (action, label)| {
                let ink = if primary { t.on_accent } else { t.text };
                let install = action == Action::InstallBackend;
                d.child(
                    self.button(
                        format!("setup-{index}"),
                        label,
                        primary,
                        cx,
                        move |s, cx| s.run_setup(action, cx),
                    )
                    .when(install, |b| b.child(icon("external-link", 13., ink))),
                )
            })
    }

    fn run_setup(&mut self, action: Action, cx: &mut Context<Self>) {
        match action {
            Action::OpenSettings => {
                self.navigate("Settings", cx);
                self.section = "Daemon & Security";
            }
            Action::AddRemote => self.open_remote(Value::Null, cx),
            Action::NewMount => self.open_mount("", Value::Null, cx),
            Action::InstallBackend => {
                cx.open_url(string(&self.data["prereqs"]["mountBackend"]["installUrl"]))
            }
            Action::OpenBrowser => self.navigate("Browser", cx),
        }
    }

    /// Local rclone and mount backend status. `mounting_only` is Storage's plain footer line.
    pub(crate) fn prerequisites(&self, mounting_only: bool, cx: &mut Context<Self>) -> Option<Div> {
        let t = self.theme;
        let p = &self.data["prereqs"];
        let backend = &p["mountBackend"];
        let windows = p["platform"] == "win32";
        let checks_rclone = !mounting_only && self.data["daemon"]["mode"] != "attached";
        let missing = checks_rclone && p["rcloneInstalled"] == false;
        let available = backend["available"] == true;
        let nfs = storage::mount_type_available(&self.data, "nfsmount")
            && self.data["daemon"]["mode"] == "managed";
        let needs_mount = !available && !nfs;
        if p.is_null() || (!missing && windows && available) {
            return None;
        }
        let warning = missing || needs_mount;
        let name = text(&backend["name"]);
        let url = text(&backend["installUrl"]);
        let mut facts = Vec::new();
        if checks_rclone {
            facts.push(if missing {
                "rclone binary missing".to_owned()
            } else {
                "rclone installed".into()
            });
        }
        if available && !windows {
            facts.push(format!("{name} detected"));
        } else if !available {
            facts.push(if nfs {
                "Built-in NFS is available in the mount profile".into()
            } else {
                format!("{name} missing")
            });
        }
        let copy = div()
            .when(!mounting_only, |d| {
                d.child(
                    div()
                        .min_h(px(LINE))
                        .font_weight(FontWeight::BOLD)
                        .child(if warning {
                            "Local setup"
                        } else {
                            "Local prerequisites ready"
                        }),
                )
            })
            .child(self.secondary(format!("{}.", facts.join(". "))));
        let plain = move |b: Stateful<Div>| {
            b.when(mounting_only, |b| {
                b.border_0()
                    .px_1()
                    .bg(gpui::transparent_black())
                    .text_color(t.secondary)
            })
        };
        let actions = row()
            .when(needs_mount && !url.is_empty(), |d| {
                d.child(
                    plain(self.button(
                        "install-backend",
                        format!("Install {name}"),
                        false,
                        cx,
                        move |_, cx| cx.open_url(&url),
                    ))
                    .child(icon(
                        "external-link",
                        13.,
                        if mounting_only { t.secondary } else { t.text },
                    )),
                )
            })
            .when(warning, |d| {
                d.child(plain(self.button(
                    "prereqs-settings",
                    "Settings",
                    false,
                    cx,
                    |s, cx| {
                        s.navigate("Settings", cx);
                        s.section = "Daemon & Security";
                    },
                )))
            });
        Some(
            row()
                .flex_none()
                .flex_wrap()
                .justify_between()
                .gap_x_4()
                .gap_y_2()
                .map(|d| {
                    if mounting_only {
                        return d.text_size(px(12.)).line_height(px(18.));
                    }
                    d.px_4()
                        .py_2()
                        .rounded(px(10.))
                        .border_1()
                        .border_color(if warning {
                            t.amber.opacity(AMBER_BORDER)
                        } else {
                            t.border
                        })
                        .when(warning, |d| d.bg(t.amber.opacity(AMBER_SUBTLE)))
                })
                .child(copy)
                .child(actions),
        )
    }
}
