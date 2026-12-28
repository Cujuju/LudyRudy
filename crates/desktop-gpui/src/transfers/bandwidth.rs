use super::*;

const METHOD: &str = "bandwidthLimit";

impl Desktop {
    fn apply_limit(&mut self, cx: &mut Context<Self>) {
        let value = self.value("rate").trim();
        if !value.is_empty() && !self.data["stats"].is_null() && !self.pending.contains(METHOD) {
            self.invoke(METHOD, json!([value]), cx);
        }
    }

    pub(super) fn bandwidth_editor(&self, disabled: bool, cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let mut actions = row().justify_end();
        actions = if disabled || self.value("rate").trim().is_empty() {
            actions.child(self.unavailable_action("Apply limit"))
        } else {
            actions.child(self.button("apply-rate", "Apply limit", true, cx, Self::apply_limit))
        };
        let editor = col()
            .id("bandwidth-editor")
            .debug_selector(|| "bandwidth-editor".to_owned())
            .track_focus(&self.drawer_focus)
            .tab_group()
            .tab_stop(false)
            .role(Role::Dialog)
            .aria_label("Custom bandwidth limit")
            .occlude()
            .w(px(300.))
            .gap_2()
            .p_3()
            .rounded_md()
            .border_1()
            .border_color(t.border_strong)
            .bg(t.raised)
            .shadow_lg()
            .on_mouse_down_out(cx.listener(|s, _, _, cx| {
                if !s.pending.contains(METHOD) {
                    s.dismiss();
                    cx.notify();
                }
            }))
            .child(
                col().gap_1().child("Custom bandwidth limit").child(
                    self.field("rate", "10M", false, cx)
                        .on_key_down(cx.listener(|s, e: &gpui::KeyDownEvent, _, cx| {
                            if e.keystroke.key == "enter" {
                                s.apply_limit(cx);
                                cx.stop_propagation();
                            }
                        })),
                ),
            )
            .child(self.muted("For example, 10M limits transfers to 10 MiB/s."))
            .child(actions)
            .child(
                div()
                    .absolute()
                    .track_focus(&self.drawer_end)
                    .tab_stop(false),
            );
        div()
            .absolute()
            .top_full()
            .mt_1()
            .right_0()
            .child(gpui::deferred(
                gpui::anchored()
                    .anchor(gpui::Anchor::TopRight)
                    .child(editor),
            ))
    }
}

#[gpui::test]
fn custom_limit_is_anchored_and_focus_returns(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let original = cx.update(|w, cx| w.focused(cx).unwrap());
    app.update(cx, |s, cx| {
        s.page = "Transfers";
        s.data["stats"] = json!({"bwLimit":"off"});
        s.pending.insert("completedTransfers");
        s.edit_panel(METHOD, json!({"rate":"10M"}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let bounds = cx.debug_bounds("bandwidth-editor").unwrap();
    assert_eq!(bounds.size.width, px(300.));
    assert!(bounds.top() > px(32.));
    cx.simulate_keystrokes("escape");
    cx.update(|w, cx| {
        assert!(app.read(cx).panel.is_none());
        assert!(original.is_focused(w));
    });
}
