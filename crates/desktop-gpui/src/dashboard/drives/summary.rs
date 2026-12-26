use super::*;

impl Desktop {
    pub(super) fn mount_summary(&self, route: &Route, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let (count, speed) = route.activity(&self.data);
        let status = route.m["status"].as_str().unwrap_or("Saved");
        let mounted = status == "mounted";
        let chip = |d: Div| {
            d.text_size(px(11.))
                .line_height(px(16.5))
                .py(px(2.))
                .px_2()
                .border_1()
        };
        row()
            .flex_wrap()
            .justify_between()
            .gap_y_1()
            .text_size(px(12.))
            .line_height(px(18.))
            .child(drive(route.color(t), 24., t, self.scale))
            .child(
                bold(route.name.clone())
                    .font_weight(FontWeight(650.))
                    .mr_auto(),
            )
            .child(
                chip(div())
                    .rounded_sm()
                    .text_color(if mounted { t.green } else { t.secondary })
                    .bg(if mounted {
                        t.green.opacity(0.12)
                    } else {
                        t.raised
                    })
                    .border_color(if mounted {
                        t.green.opacity(0.38)
                    } else {
                        t.border
                    })
                    .child(status.to_owned()),
            )
            .when(count > 0, |d| {
                let rate = format!("{}/s", bytes(speed));
                d.child(
                    chip(row())
                        .id("mount-transfers")
                        .debug_selector(|| "mount-transfers".into())
                        .role(Role::Button)
                        .aria_label(format!("{count} active transfers, {rate}"))
                        .focusable()
                        .tab_stop(true)
                        .cursor_pointer()
                        .focus_visible(move |s| s.shadow(t.focus_ring()))
                        .rounded_full()
                        .gap(px(6.))
                        .border_color(t.green.opacity(0.38))
                        .bg(t.green.opacity(0.12))
                        .hover(move |s| s.bg(t.hover))
                        .child(icon("activity", 13., t.green))
                        .child(format!("{count} active"))
                        .child(div().text_color(t.secondary).child(rate))
                        .on_click(cx.listener(|s, _, _, cx| s.navigate("Transfers", cx))),
                )
            })
            .when_some(route.p["vfsCacheMode"].as_str(), |d, mode| {
                d.child(
                    row()
                        .gap_1()
                        .child(self.muted("VFS cache"))
                        .child(mode.to_owned()),
                )
            })
    }
}

#[gpui::test]
fn only_busy_mounts_link_to_transfers(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| tokio_bridge::init(cx).unwrap());
    let (app, cx) = cx.add_window_view(Desktop::fixture);
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let pill = cx.debug_bounds("mount-transfers").unwrap();
    cx.simulate_click(pill.center(), Default::default());
    app.update(cx, |s, cx| {
        assert_eq!(s.page, "Transfers");
        s.data["stats"]["transferring"] = json!([]);
        s.navigate("Dashboard", cx);
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("mount-transfers").is_none());
}
