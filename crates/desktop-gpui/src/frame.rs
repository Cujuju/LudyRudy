mod sidebar;
use super::*;
use gpui::{ClickEvent, KeyDownEvent, WindowAppearance, linear_color_stop, linear_gradient, white};

const TILES: [(&str, u32, u32); 6] = [
    ("layout-dashboard", 0x8b7cff, 0x5b3fd6),
    ("hard-drive", 0x1e9be8, 0x2559d9),
    ("folder-open", 0xdd7210, 0xc2410c),
    ("arrow-left-right", 0x0e9f7e, 0x047857),
    ("scroll-text", 0xe64472, 0xb3134a),
    ("settings", 0x78849a, 0x4b5563),
];

impl Desktop {
    fn advance_focus(&self, reverse: bool, w: &mut Window, cx: &mut Context<Self>) {
        if reverse {
            w.focus_prev(cx)
        } else {
            w.focus_next(cx)
        }
        if self.panel.is_some() && !self.drawer_focus.contains_focused(w, cx) {
            if reverse {
                w.focus(&self.drawer_end, cx);
                w.focus_prev(cx)
            } else {
                w.focus(&self.drawer_focus, cx);
                w.focus_next(cx)
            }
        }
    }
    fn toggle_sidebar(&mut self, cx: &mut Context<Self>) {
        self.invoke("updateGeneral",json!([{"sidebarCollapsed":self.data["settings"]["general"]["sidebarCollapsed"]!=true}]),cx)
    }
    fn titlebar(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let state = string(&self.data["daemon"]["state"]);
        let running = state == "running";
        let maximized = window.is_maximized();
        let dot = match state {
            "running" => t.green,
            "error" => t.red_light,
            "starting" => t.amber,
            _ => t.disabled,
        };
        let mut bar = row()
            .gap_0()
            .h(px(32.))
            .flex_none()
            .border_b_1()
            .border_color(t.border)
            .bg(t.surface)
            .child(
                row()
                    .id("drag")
                    .h_full()
                    .text_color(t.soft)
                    .pl(px(if cfg!(target_os = "macos") { 82. } else { 3.5 }))
                    .flex_1()
                    .on_mouse_down(MouseButton::Left, |e, w, _| {
                        if e.click_count == 2 {
                            w.zoom_window()
                        } else {
                            w.start_window_move()
                        }
                    })
                    .child(img("relay.svg").size(px(24.)))
                    .child(
                        svg()
                            .path("wordmark.svg")
                            .w(px(90.))
                            .h(px(21.))
                            .text_color(t.text),
                    ),
            )
            .child(
                row()
                    .id("build")
                    .focusable()
                    .tab_stop(true)
                    .role(Role::Button)
                    .aria_label(format!("rclone {state} · Updates"))
                    .justify_center()
                    .cursor_pointer()
                    .size(px(24.))
                    .rounded_md()
                    .hover(move |s| s.bg(t.hover))
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.section = "Updates";
                        s.navigate("Settings", cx)
                    }))
                    .child(div().size(px(8.)).rounded_full().bg(dot)),
            );
        for (name, label, method) in [
            if running {
                ("square", "Stop", "stopDaemon")
            } else {
                ("play", "Start", "startDaemon")
            },
            ("rotate-cw", "Restart", "restartDaemon"),
        ] {
            let busy = state == "starting" || self.pending.iter().any(|m| m.ends_with("Daemon"));
            bar = bar.child(
                row()
                    .id(label)
                    .role(Role::Button)
                    .aria_label(label)
                    .focusable()
                    .tab_stop(true)
                    .size(px(24.))
                    .ml_1()
                    .justify_center()
                    .rounded_md()
                    .cursor_pointer()
                    .hover(move |s| s.bg(t.hover))
                    .focus_visible(move |s| s.border_2().border_color(t.accent_light))
                    .when(busy, |d| d.opacity(0.55))
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if !busy && s.panel.is_none() {
                            s.invoke(method, json!([]), cx);
                            cx.notify()
                        }
                    }))
                    .child(if name == "square" {
                        div()
                            .size(px(12.))
                            .rounded(px(2.))
                            .bg(t.secondary)
                            .into_any_element()
                    } else {
                        icon(name, 15., t.secondary).into_any_element()
                    }),
            );
        }
        bar = bar.child(div().mx_4().w_px().h(px(16.)).bg(t.border));
        if !cfg!(target_os = "macos") {
            for (name, label, size) in [
                ("minus", "Minimize", 15.),
                (if maximized { "copy" } else { "square" }, "Maximize", 13.),
                ("x", "Close", 16.),
            ] {
                bar = bar.child(
                    row()
                        .id(label)
                        .role(Role::Button)
                        .aria_label(label)
                        .justify_center()
                        .h_full()
                        .w(px(44.))
                        .cursor_pointer()
                        .hover(move |s| {
                            s.bg(if name == "x" {
                                t.red.opacity(0.16)
                            } else {
                                t.hover
                            })
                        })
                        .on_click(cx.listener(move |s, _, w, cx| match name {
                            "minus"
                                if s.tray.is_some()
                                    && s.data["settings"]["general"]["minimizeToTray"] == true =>
                            {
                                platform::hide(w, cx)
                            }
                            "minus" => w.minimize_window(),
                            "x" => s.close(w, cx),
                            _ => w.zoom_window(),
                        }))
                        .child(icon(name, size, t.text)),
                );
            }
        }
        bar
    }
}
impl Render for Desktop {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.width = window.viewport_size().width.into();
        let active = self
            .field_handles
            .borrow()
            .iter()
            .find_map(|(k, h)| h.is_focused(window).then(|| k.clone()));
        if active != self.active_field {
            self.active_field = active;
            self.input.end_composition();
        }
        let old_theme = self.theme.id;
        self.system_light = matches!(
            window.appearance(),
            WindowAppearance::Light | WindowAppearance::VibrantLight
        );
        self.theme = Theme::resolve(
            string(&self.data["settings"]["general"]["theme"]),
            self.system_light,
        );
        let t = self.theme;
        self.prepare_views(cx);
        if old_theme != self.theme.id {
            self.deliver(Vec::new(), cx);
        }
        let page = match self.page {
            "Storage" => self.storage(cx),
            "Browser" => self.browser(cx),
            "Transfers" => self.transfers(cx),
            "Logs" => self.logs(cx),
            "Settings" => self.settings(cx),
            _ => self.dashboard(cx),
        };
        let mut content = col().flex_1().size_full().min_w_0().min_h_0().p_3();
        let persistent = self.data["settingsProblem"].as_str();
        let issue = persistent
            .map(String::from)
            .or_else(|| self.error.clone())
            .or_else(|| {
                self.data["stale"]
                    .as_object()?
                    .iter()
                    .next()
                    .map(|(k, v)| format!("{k} may be out of date. {}", string(v)))
            });
        if let Some(e) = issue {
            content = content.child(
                row()
                    .p_2()
                    .justify_between()
                    .bg(t.red.opacity(0.16))
                    .text_color(t.red_light)
                    .child(div().flex_1().child(e))
                    .child(if persistent.is_some() {
                        self.command(
                            "profile-location",
                            "Open data folder",
                            "openPath",
                            json!(["data"]),
                            cx,
                        )
                    } else if self.data["daemon"]["requiresPassword"] == true
                        && self.page != "Settings"
                    {
                        self.button("unlock-config", "Unlock config", true, cx, |s, cx| {
                            s.navigate("Settings", cx);
                            s.section = "Daemon & Security";
                        })
                    } else if self.error.is_none() {
                        self.command("retry-inventory", "Retry", "refresh", json!([]), cx)
                    } else {
                        self.button("dismiss-error", "Dismiss", false, cx, |s, _| s.error = None)
                    }),
            );
        }
        let mut body = div()
            .relative()
            .flex()
            .flex_1()
            .min_h_0()
            .child(self.sidebar(cx))
            .child(content.child(page));
        if let Some(overlay) = self.overlay(cx) {
            if self.previous_focus.is_none() {
                self.previous_focus =
                    Some(window.focused(cx).unwrap_or_else(|| self.focus.clone()));
                window.focus(&self.drawer_focus, cx);
            }
            body = body.child(overlay);
        } else if let Some(previous) = self.previous_focus.take() {
            window.focus(&previous, cx);
        }
        col()
            .id("app")
            .role(Role::Application)
            .aria_label("LudyRudy")
            .track_focus(&self.focus)
            .size_full()
            .gap_0()
            .text_size(px(13.))
            .line_height(px(19.5))
            .text_color(t.text)
            .bg(t.background)
            .when(cfg!(windows), |d| d.font_family("Segoe UI"))
            .on_key_down(cx.listener(|s, e: &KeyDownEvent, w, cx| {
                let k = &e.keystroke;
                match k.key.as_str() {
                    "tab" => s.advance_focus(k.modifiers.shift, w, cx),
                    "escape" if s.panel.is_some_and(|p| !s.pending.contains(p)) => s.dismiss_top(),
                    "b" if (k.modifiers.control || k.modifiers.platform) && s.panel.is_none() => {
                        s.toggle_sidebar(cx)
                    }
                    _ => return,
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .child(self.titlebar(window, cx))
            .child(body)
    }
}
