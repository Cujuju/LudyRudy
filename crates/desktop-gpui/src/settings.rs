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
    pub(crate) fn setting(
        &self,
        section: &'static str,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let checked = self.data["settings"][section][key] == true;
        self.toggle_row(key, label, checked, cx, move |s, cx| {
            s.invoke(method(section), json!([{(key):!checked}]), cx)
        })
        .into_any_element()
    }
    /// `.setting-row`: a label on the left and its control on the right.
    pub(crate) fn setting_row(&self, label: impl IntoElement, control: impl IntoElement) -> Div {
        row().gap_4().justify_between().child(label).child(control)
    }
    /// `.setting-row-copy`: a label over 11px help that wraps at 60 characters.
    pub(crate) fn setting_copy(
        &self,
        label: impl IntoElement,
        help: impl Into<SharedString>,
    ) -> Div {
        // 60ch in 11px Segoe UI.
        const HELP_WIDTH: f32 = 356.;
        const COPY_BASIS: f32 = 240.;
        col()
            .gap(px(2.))
            .flex_1()
            .flex_basis(px(COPY_BASIS))
            .min_w_0()
            .child(label)
            .child(
                self.secondary(help)
                    .text_size(px(11.))
                    .line_height(px(16.5))
                    .max_w(px(HELP_WIDTH)),
            )
    }
    pub(crate) fn setting_select(
        &self,
        section: &'static str,
        key: &'static str,
        label: &'static str,
        options: &[(&'static str, &'static str)],
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let choices = options
            .iter()
            .map(|&(v, name)| Choice::new(v, name))
            .collect();
        let current = string(&self.data["settings"][section][key]);
        let control = self.select(key, label, current, choices, cx, move |s, value, cx| {
            s.invoke(method(section), json!([{(key):value}]), cx)
        });
        self.setting_row(label, control).into_any_element()
    }
    /// A Settings panel: header with an optional chip, then rows separated by rules.
    pub(crate) fn preferences(
        &self,
        heading: &'static str,
        chip: Option<Div>,
        rows: Vec<AnyElement>,
    ) -> Div {
        const HEADER_HEIGHT: f32 = 48.;
        let border = self.theme.border;
        self.card()
            .flex_none()
            .child(
                row()
                    .min_h(px(HEADER_HEIGHT))
                    .gap_3()
                    .px_4()
                    .py_2()
                    .justify_between()
                    .border_b_1()
                    .border_color(border)
                    .child(panel_heading(heading))
                    .children(chip),
            )
            .child(
                col()
                    .p_4()
                    .children(rows.into_iter().enumerate().map(|(i, child)| {
                        div()
                            .min_w_0()
                            .when(i > 0, |d| d.pt_3().border_t_1().border_color(border))
                            .child(child)
                    })),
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
            .min_h_0()
            .when(!narrow, |d| d.self_stretch())
            // Extend over the page margins, so the scrollbar sits at the window's edge.
            .my(px(-frame::PAGE_MARGIN))
            .mr(px(-frame::PAGE_MARGIN))
            .py(px(frame::PAGE_MARGIN))
            .pr(px(frame::PAGE_MARGIN))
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
                    .group(BUTTON_GROUP)
                    .child(if active {
                        icon(name, 16., t.accent_text())
                    } else {
                        t.quiet().icon(name, 16.)
                    })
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
                    .focus_visible(move |s| s.shadow(t.focus_ring_on(t.background)))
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
                        .child(panel_heading(caption)),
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
            "About" => self.about(),
            _ => self.window_behavior(cx),
        });
        row()
            .size_full()
            .when(narrow, |d| d.flex_col())
            .items_start()
            .gap(px(CARD_GAP))
            .child(nav)
            .child(self.scroll(content))
            .into_any_element()
    }
    fn window_behavior(&self, cx: &mut Context<Self>) -> Div {
        let mut rows = Vec::new();
        if !self.demo && profile::login::supported() {
            rows.push(self.setting("general", "launchAtLogin", "Launch at login", cx));
            if cfg!(target_os = "macos")
                && self.data["settings"]["general"]["launchAtLogin"] == true
            {
                rows.push(self.secondary("If macOS requests approval, allow LudyRudy in System Settings → General → Login Items.").into_any_element());
            }
        }
        for (key, label) in [
            ("startMinimized", "Start minimized"),
            (
                "closeToTray",
                if cfg!(target_os = "macos") {
                    "Close to menu bar"
                } else {
                    "Close to tray"
                },
            ),
            (
                "minimizeToTray",
                if cfg!(target_os = "macos") {
                    "Minimize to menu bar"
                } else {
                    "Minimize to tray"
                },
            ),
        ] {
            rows.push(self.setting("general", key, label, cx));
        }
        self.preferences("Window behavior", None, rows)
    }
    fn about(&self) -> Div {
        // The renderer sizes this column to its widest label, "Platform".
        const LABEL_WIDTH: f32 = 51.;
        // Named as in Node's `process.arch`, like `prereqs::PLATFORM`.
        const ARCH: &str = match std::env::consts::ARCH.as_bytes() {
            b"x86_64" => "x64",
            b"aarch64" => "arm64",
            _ => std::env::consts::ARCH,
        };
        let rclone = self.data["daemon"]["version"]
            .as_str()
            .or(self.data["prereqs"]["rcloneVersion"].as_str())
            .unwrap_or("Unavailable");
        let rows = [
            ("Version", VERSION.to_owned(), true),
            ("Build", env!("LUDYRUDY_BUILD_ID").to_owned(), true),
            ("rclone", rclone.to_owned(), true),
            (
                "Platform",
                format!("{} / {}", ludyrudy_core::prereqs::PLATFORM, ARCH),
                true,
            ),
            ("License", "MIT".to_owned(), false),
        ]
        .map(|(label, value, mono)| {
            row()
                .gap_3()
                .child(self.secondary(label).w(px(LABEL_WIDTH)).flex_none())
                .child(div().when(mono, |d| d.font_family(MONO)).child(value))
                .into_any_element()
        });
        self.preferences("About LudyRudy", None, rows.into())
    }
}
