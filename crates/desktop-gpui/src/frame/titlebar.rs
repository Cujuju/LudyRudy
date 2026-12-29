use super::*;

pub(crate) struct Tip(pub String, pub Theme);
impl Render for Tip {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .px_2()
            .py_1()
            .rounded_md()
            .bg(self.1.raised)
            .text_color(self.1.text)
            .text_size(px(12.))
            .border_1()
            .border_color(self.1.border)
            .shadow_md()
            .child(self.0.clone())
    }
}
impl Desktop {
    pub(super) fn titlebar(&self, window: &Window, covered: bool, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let state = string(&self.data["daemon"]["state"]);
        let running = state == "running";
        let attached = self.data["daemon"]["mode"] == "attached";
        let installing = self.data["prereqs"]["rcloneInstalled"] == false
            && matches!(
                string(&self.data["prereqs"]["rcloneUpdate"]["state"]),
                "checking" | "downloading"
            );
        let status = if installing {
            "installing"
        } else if !running && !attached && self.data["prereqs"]["rcloneInstalled"] == false {
            "not installed"
        } else {
            state
        };
        let title = format!("rclone {status} · LudyRudy {VERSION} · Updates");
        let maximized = window.is_maximized();
        let dot = match state {
            "running" => t.green,
            "error" => t.red_light,
            "starting" => t.amber,
            _ => t.muted,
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
                    .pl(px(if cfg!(target_os = "macos") { 85.5 } else { 3.5 }))
                    .flex_1()
                    .on_mouse_down(MouseButton::Left, |e, w, _| {
                        if e.click_count == 2 {
                            w.zoom_window()
                        } else {
                            w.start_window_move()
                        }
                    })
                    .child(asset_img("relay.svg", 24., 24., self.scale, true))
                    .child(
                        svg()
                            .path("wordmark.svg")
                            .w(px(90.))
                            .h(px(21.))
                            .text_color(t.text),
                    ),
            );
        let mut daemon = row().gap_0().flex_none().child(
            button_from(row().id("build"), title.clone())
                .into_div()
                .tooltip(move |_, cx| cx.new(|_| Tip(title.clone(), t)).into())
                .justify_center()
                .size(px(24.))
                .rounded_md()
                .focus_visible(move |s| s.shadow(t.focus_ring()))
                .on_click(cx.listener(|s, _, _, cx| {
                    if s.panel.is_none() {
                        s.section = "Updates";
                        s.navigate("Settings", cx)
                    }
                }))
                .child(
                    div()
                        .size(px(8.))
                        .rounded_full()
                        .bg(dot)
                        .when(running, |d| {
                            d.shadow(vec![
                                gpui::BoxShadow::new(px(0.), px(0.), t.green.opacity(0.12))
                                    .spread_radius(px(4.)),
                            ])
                        }),
                ),
        );
        for (name, label, method) in [
            if running {
                ("square", "Stop", "stopDaemon")
            } else {
                ("play", "Start", "startDaemon")
            },
            (
                "rotate-cw",
                if attached && !running {
                    "Reconnect"
                } else {
                    "Restart"
                },
                "restartDaemon",
            ),
        ] {
            if attached && method == "startDaemon" {
                continue;
            }
            let busy = installing
                || state == "starting"
                || self.pending.iter().any(|m| m.ends_with("Daemon"));
            let tint = t.icon_tint();
            daemon = daemon.child(
                button_from(row().id(label), label)
                    .disabled(busy)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if s.panel.is_none() {
                            s.invoke(method, json!([]), cx);
                            cx.notify()
                        }
                    }))
                    .into_div()
                    .tooltip(move |_, cx| cx.new(|_| Tip(label.into(), t)).into())
                    .size(px(24.))
                    .ml_1()
                    .justify_center()
                    .rounded_md()
                    .when(!busy, |d| {
                        d.group(BUTTON_GROUP).hover(move |s| s.bg(tint.fill))
                    })
                    .focus_visible(move |s| s.shadow(t.focus_ring()))
                    .when(busy, |d| d.opacity(DISABLED_OPACITY))
                    .child(if name == "square" {
                        div()
                            .size(px(12.))
                            .rounded(px(2.))
                            .bg(if busy { t.disabled } else { t.secondary })
                            .when(!busy, |d| {
                                d.group_hover(BUTTON_GROUP, move |s| s.bg(tint.hover))
                            })
                            .into_any_element()
                    } else {
                        tint.icon(name, 15.).into_any_element()
                    }),
            );
        }
        let controls = show_window_controls(window.window_decorations());
        bar = bar.child(layer("daemon-layer", covered, daemon)).child(
            div()
                .mr_4()
                .when(controls, |d| d.ml_3().w_px().h(px(16.)).bg(t.border)),
        );
        if controls {
            for (name, label, size) in [
                ("minus", "Minimize", 15.),
                (
                    if maximized { "copy" } else { "square" },
                    if maximized { "Restore" } else { "Maximize" },
                    13.,
                ),
                ("x", "Close", 16.),
            ] {
                bar = bar.child(
                    button_from(row().id(label), label)
                        .into_div()
                        .focus_visible(move |s| {
                            s.shadow(vec![
                                gpui::BoxShadow::new(px(0.), px(0.), t.accent_light)
                                    .spread_radius(px(2.))
                                    .inset(),
                            ])
                        })
                        .group(label)
                        .justify_center()
                        .h_full()
                        .w(px(44.))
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
                        .child(icon(name, size, t.text).when(name == "x", |d| {
                            d.group_hover(label, |d| d.text_color(t.red_light))
                        })),
                );
            }
        }
        bar
    }
}

pub(crate) fn show_window_controls(decorations: gpui::Decorations) -> bool {
    !cfg!(target_os = "macos")
        && !(cfg!(target_os = "linux") && decorations == gpui::Decorations::Server)
}

#[cfg(target_os = "linux")]
#[test]
fn linux_window_controls_follow_decoration_mode() {
    assert!(!show_window_controls(gpui::Decorations::Server));
    assert!(show_window_controls(gpui::Decorations::Client {
        tiling: Default::default(),
    }));
}
