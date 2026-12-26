mod appearance;
mod daemon;
use super::*;
use crate::storage::controls::{bold, text};

const SECTIONS: [(&str, &str, &str, &str); 6] = [
    (
        "General",
        "settings",
        "PREFERENCES",
        "Startup and window controls",
    ),
    ("Appearance", "palette", "", ""),
    (
        "Daemon & Security",
        "shield-check",
        "SYSTEM",
        "rclone and configuration encryption",
    ),
    ("Notifications", "bell", "", "Desktop alerts and delivery"),
    (
        "Updates",
        "cloud-download",
        "APPLICATION",
        "Release channel and installation",
    ),
    ("About", "info", "", "LudyRudy"),
];
fn method(section: &str) -> &'static str {
    match section {
        "general" => "updateGeneral",
        "notifications" => "updateNotifications",
        "daemon" => "updateDaemon",
        "updates" => "updateUpdates",
        _ => unreachable!(),
    }
}
impl Desktop {
    pub(crate) fn setting(
        &self,
        section: &'static str,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
    ) -> Div {
        let checked = self.data["settings"][section][key] == true;
        let t = self.theme;
        row().justify_between().min_h(px(32.)).child(label).child(
            row()
                .id(key)
                .role(Role::Switch)
                .aria_label(label)
                .focusable()
                .tab_stop(true)
                .cursor_pointer()
                .w(px(36.))
                .h(px(20.))
                .rounded_full()
                .p(px(3.))
                .bg(if checked { t.accent } else { t.border_strong })
                .focus_visible(move |s| s.border_1().border_color(t.accent_light))
                .when(checked, |d| d.justify_end())
                .child(div().size(px(14.)).rounded_full().bg(gpui::white()))
                .on_click(cx.listener(move |s, _, _, cx| {
                    s.invoke(method(section), json!([{(key):!checked}]), cx);
                    cx.notify()
                })),
        )
    }
    pub(crate) fn options_row(
        &self,
        section: &'static str,
        key: &'static str,
        label: &'static str,
        options: &[(&'static str, &'static str)],
        cx: &mut Context<Self>,
    ) -> Div {
        let selected = &self.data["settings"][section][key];
        row()
            .flex_wrap()
            .justify_between()
            .child(label)
            .child(
                row()
                    .flex_wrap()
                    .gap_1()
                    .children(options.iter().map(|&(v, name)| {
                        self.button(
                            format!("{key}-{v}"),
                            name,
                            *selected == v,
                            cx,
                            move |s, cx| s.invoke(method(section), json!([{(key):v}]), cx),
                        )
                    })),
            )
    }
    pub(crate) fn preferences(&self, heading: &'static str) -> Div {
        self.card().flex_none().p_4().gap_3().child(
            bold(heading)
                .text_size(px(15.))
                .pb_3()
                .border_b_1()
                .border_color(self.theme.border),
        )
    }
    fn hero(&self) -> Div {
        let t = self.theme;
        let mut shapes = String::new();
        for i in 0..39 {
            let opacity = 0.08 + (1. - ((i - 19) as f32).abs() / 20.) * 0.32;
            shapes.push_str(&format!(
                r#"<path opacity="{opacity}" d="M-50 {} C160 {} 263 {} 387 {} S670 {} 820 {}"/>"#,
                105 + i * 5,
                335 - i * 3,
                218 - i * 10,
                92. - i as f32 * 2.8,
                -175 + i * 9,
                60. + i as f32 * 4.3
            ));
        }
        let svg = art(format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="750" height="202" viewBox="0 0 750 202" preserveAspectRatio="none" stroke="{}" fill="none">{shapes}</svg>"#,
            hex(t.accent_light)
        ));
        row()
            .relative()
            .min_h(px(110.))
            .flex_none()
            .overflow_hidden()
            .bg(gpui::linear_gradient(
                120.,
                gpui::linear_color_stop(t.surface, 0.),
                gpui::linear_color_stop(t.sunken, 1.),
            ))
            .rounded(px(10.))
            .border_1()
            .border_color(t.border)
            .px_6()
            .py_3()
            .gap_4()
            .child(
                svg.absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(gpui::ObjectFit::Fill),
            )
    }

    pub(crate) fn settings(&mut self, cx: &mut Context<Self>) -> AnyElement {
        if self.section == "Daemon & Security" {
            for key in ["binaryPath", "defaultCacheDir", "endpoint"] {
                self.fields
                    .entry(key.to_owned())
                    .or_insert_with(|| text(&self.data["settings"]["daemon"][key]));
            }
        }
        let t = self.theme;
        let mut nav = col()
            .gap_0()
            .w(px(208.))
            .flex_none()
            .h_full()
            .border_r_1()
            .border_color(t.border)
            .pr_3()
            .child(bold("Settings").text_size(px(25.)).m_2());
        let mut content = col()
            .id(self.section)
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .child(bold(self.section).text_size(px(22.)).my_1());
        for (label, name, group, caption) in SECTIONS {
            let active = self.section == label;
            if !group.is_empty() {
                nav = nav.child(self.muted(group).mt_6().mx_2().mb_1().text_size(px(10.)));
            }
            nav = nav.child(
                row()
                    .id(format!("section-{label}"))
                    .focusable()
                    .tab_stop(true)
                    .role(Role::Button)
                    .aria_label(label)
                    .cursor_pointer()
                    .h(px(40.))
                    .px_2()
                    .rounded_md()
                    .gap_3()
                    .text_color(if active { t.accent_light } else { t.secondary })
                    .child(icon(
                        name,
                        16.,
                        if active { t.accent_light } else { t.secondary },
                    ))
                    .child(label)
                    .when(active, |d| d.bg(t.accent.opacity(0.14)))
                    .hover(move |d| d.bg(t.hover))
                    .focus_visible(move |s| s.border_1().border_color(t.accent_light))
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.section = label;
                        s.dismiss();
                        cx.notify()
                    })),
            );
            if active && !caption.is_empty() {
                content = content.child(
                    self.hero()
                        .child(icon(name, 32., t.accent_light))
                        .child(bold(caption).text_size(px(15.))),
                );
            }
        }
        let version = env!("CARGO_PKG_VERSION");
        nav = nav.child(
            row()
                .mt_auto()
                .pt_4()
                .border_t_1()
                .border_color(t.border)
                .child(img("relay.svg").size(px(32.)))
                .child(
                    col()
                        .gap_0()
                        .child("LudyRudy")
                        .child(self.muted(format!("Version {version}"))),
                ),
        );
        content = content.child(match self.section {
            "Appearance" => self.appearance(cx),
            "Daemon & Security" => self.daemon_preferences(cx),
            "Notifications" => self.notification_settings(cx),
            "Updates" => self
                .preferences("Updates")
                .child(self.options_row(
                    "updates",
                    "channel",
                    "Channel",
                    &[("stable", "Stable"), ("nightly", "Nightly")],
                    cx,
                ))
                .child(
                    self.muted("This standalone build does not have an application update feed."),
                )
                .child(
                    self.button("releases", "View releases", false, cx, |_, cx| {
                        cx.open_url("https://github.com/Cujuju/LudyRudy/releases")
                    }),
                ),
            "About" => self
                .preferences("About LudyRudy")
                .child(self.property("Version", version))
                .child(self.property("rclone", text(&self.data["daemon"]["version"])))
                .child(self.property(
                    "Platform",
                    format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
                ))
                .child(self.property("License", "MIT")),
            _ => self
                .preferences("Window behavior")
                .when(!self.demo && profile::login::supported(), |d| {
                    d.child(self.setting("general", "launchAtLogin", "Launch at login", cx))
                })
                .child(self.setting("general", "startMinimized", "Start minimized", cx))
                .child(self.setting("general", "closeToTray", "Close to tray", cx))
                .child(self.setting("general", "minimizeToTray", "Minimize to tray", cx)),
        });
        row()
            .size_full()
            .items_start()
            .gap_3()
            .child(nav)
            .child(content)
            .into_any_element()
    }
}
