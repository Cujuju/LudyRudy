mod appearance;
mod daemon;
use super::*;
use crate::storage::controls::{bold, text};

const NAV_WIDTH: f32 = 208.;
const STACK_BREAKPOINT: f32 = 835.;
const CARD_GAP: f32 = 12.;

const SECTIONS: [(&str, &str, &str, &str); 6] = [
    (
        "General",
        "settings-2",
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
    pub(crate) fn toggle(
        &self,
        key: &'static str,
        label: &'static str,
        checked: bool,
    ) -> Stateful<Div> {
        let t = self.theme;
        row()
            .id(key)
            .role(Role::Switch)
            .aria_label(label)
            .aria_toggled(checked.into())
            .focusable()
            .tab_stop(true)
            .cursor_pointer()
            .flex_none()
            .w(px(34.))
            .h(px(20.))
            .rounded_full()
            .border_1()
            .border_color(t.border_strong)
            .p(px(2.))
            .bg(t.input)
            .focus_visible(move |d| d.shadow(t.focus_ring()))
            .when(checked, |d| {
                d.justify_end()
                    .bg(t.accent.opacity(0.14))
                    .border_color(t.accent.opacity(0.52))
            })
            .child(div().size(px(14.)).rounded_full().bg(if checked {
                t.accent_light
            } else {
                t.secondary
            }))
    }
    pub(crate) fn setting(
        &self,
        section: &'static str,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
    ) -> Div {
        let checked = self.data["settings"][section][key] == true;
        row().justify_between().min_h(px(32.)).child(label).child(
            self.toggle(key, label, checked)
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
    fn hero(&self, height: f32) -> Div {
        let t = self.theme;
        let nav = if self.page_width() <= STACK_BREAKPOINT {
            0.
        } else {
            NAV_WIDTH + CARD_GAP
        };
        let width = (self.page_width() - nav).round().max(200.);
        let mut shapes = String::new();
        for i in 0..39 {
            let opacity = 0.08 + (1. - ((i - 19) as f32).abs() / 20.) * 0.32;
            shapes.push_str(&format!(
                r#"<path stroke-opacity="{opacity}" d="M-50 {} C160 {} 263 {} 387 {} S670 {} 820 {}"/>"#,
                105 + i * 5,
                335 - i * 3,
                218 - i * 10,
                92. - i as f32 * 2.8,
                -175 + i * 9,
                60. + i as f32 * 4.3
            ));
        }
        // CSS radial-gradient(ellipse at bottom, ..., transparent 80%) uses farthest-corner:
        // rx = 0.5 * sqrt(2) * 0.8 = 0.565685, ry = 1.0 * sqrt(2) * 0.8 = 1.131371.
        let svg = art(
            format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 750 202" preserveAspectRatio="none">
            <defs><radialGradient id="glow" cx="0" cy="0" r="1" gradientTransform="translate(0.5 1) scale(0.565685 1.131371)"><stop stop-color="{accent}" stop-opacity=".14"/><stop offset="1" stop-color="{accent}" stop-opacity="0"/></radialGradient>
            <linearGradient id="line" gradientUnits="userSpaceOnUse" x1="0" y1="35" x2="750" y2="167"><stop offset=".2" stop-color="{ink}" stop-opacity="0"/><stop offset=".8" stop-color="{ink}"/></linearGradient></defs>
            <rect width="750" height="202" fill="url(#glow)"/><g stroke="url(#line)" fill="none">{shapes}</g></svg>"##,
                accent = hex(t.accent),
                ink = hex(t.accent_text())
            ),
            width,
            height,
            self.scale,
        );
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
        let narrow = self.page_width() <= STACK_BREAKPOINT;
        let mut nav = col()
            .gap_0()
            .flex_none()
            .when(narrow, |d| d.flex_row().flex_wrap().w_full().items_center())
            .when(!narrow, |d| {
                d.w(px(NAV_WIDTH))
                    .h_full()
                    .border_r_1()
                    .border_color(t.border)
                    .pr_3()
            })
            .child(title("Settings").m_2().when(narrow, |d| d.w_full()));
        let mut content = col()
            .id(self.section)
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .child(settings_heading(self.section).my_1().flex_none());
        for (label, name, group, caption) in SECTIONS {
            let active = self.section == label;
            if !group.is_empty() && !narrow {
                nav = nav.child(
                    sidebar_group(group)
                        .mt_6()
                        .mx_2()
                        .mb_1()
                        .text_color(t.muted),
                );
            }
            nav = nav.child(
                row()
                    .id(format!("section-{label}"))
                    .aria_selected(active)
                    .focusable()
                    .tab_stop(true)
                    .role(Role::Button)
                    .aria_label(label)
                    .cursor_pointer()
                    .h(px(40.))
                    .px_2()
                    .rounded_md()
                    .gap_3()
                    .text_color(if active { t.accent_text() } else { t.secondary })
                    .child(icon(
                        name,
                        16.,
                        if active { t.accent_text() } else { t.secondary },
                    ))
                    .child(label)
                    .when(active, |d| {
                        d.bg(t.accent.opacity(0.14)).shadow(vec![
                            gpui::BoxShadow::new(px(0.), px(0.), t.accent_light.opacity(0.28))
                                .spread_radius(px(1.))
                                .inset(),
                        ])
                    })
                    .when(!active, |d| {
                        d.hover(move |d| d.bg(t.input.opacity(0.45)).text_color(t.text))
                    })
                    .focus_visible(move |s| s.shadow(t.focus_ring()))
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.section = label;
                        s.dismiss();
                        cx.notify()
                    })),
            );
            if active && !caption.is_empty() {
                content = content.child(
                    self.hero(110.)
                        .child(icon(name, 32., t.accent_text()))
                        .child(bold(caption).text_size(px(15.))),
                );
            }
        }
        let version = VERSION;
        nav = nav.when(!narrow, |d| {
            d.child(
                row()
                    .mt_auto()
                    .px_2()
                    .pt_4()
                    .border_t_1()
                    .border_color(t.border)
                    .child(asset_img("relay.svg", 32., 32., self.scale, true))
                    .child(
                        col()
                            .gap_0()
                            .line_height(px(16.5))
                            .child("LudyRudy")
                            .child(self.muted(format!("Version {version}")).text_size(px(11.))),
                    ),
            )
        });
        content = content.child(match self.section {
            "Appearance" => self.appearance(cx),
            "Daemon & Security" => self.daemon_preferences(cx),
            "Notifications" => self.notification_settings(cx),
            "Updates" => self.update_preferences(cx),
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
                        .when(cfg!(target_os="macos") && self.data["settings"]["general"]["launchAtLogin"] == true, |d| {
                            d.child(self.muted("If macOS requests approval, allow LudyRudy in System Settings → General → Login Items."))
                        })
                })
                .child(self.setting("general", "startMinimized", "Start minimized", cx))
                .child(self.setting("general", "closeToTray", "Close to tray", cx))
                .child(self.setting("general", "minimizeToTray", "Minimize to tray", cx)),
        });
        row()
            .size_full()
            .when(narrow, |d| d.flex_col())
            .items_start()
            .gap(px(CARD_GAP))
            .child(nav)
            .child(content)
            .into_any_element()
    }
}
