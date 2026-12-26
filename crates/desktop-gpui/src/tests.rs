use super::*;

#[gpui::test]
fn dashboard_route_nodes_fit(cx: &mut gpui::TestAppContext) {
    let (_, cx) = cx.add_window_view(Desktop::fixture);
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let map = cx.debug_bounds("drive-map").unwrap();
    let first = cx.debug_bounds("drive-0").unwrap();
    let last = cx.debug_bounds("drive-2").unwrap();
    let inset = px(8.);
    assert!(first.top() + inset >= map.top(), "{first:?} {map:?}");
    assert!(last.bottom() - inset <= map.bottom(), "{last:?} {map:?}");
}

#[gpui::test]
fn drawer_confines_focus_and_escape_restores_it(cx: &mut gpui::TestAppContext) {
    let (view, cx) = cx.add_window_view(Desktop::fixture);
    let original = cx.update(|w, cx| w.focused(cx).unwrap());
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":""}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    for stroke in ["shift-tab", "tab", "tab", "tab", "tab", "tab", "shift-tab"] {
        cx.simulate_keystrokes(stroke);
        cx.update(|w, cx| {
            let focus = &view.read(cx).drawer_focus;
            assert!(focus.contains_focused(w, cx));
            assert!(!focus.is_focused(w));
        });
    }
    cx.simulate_keystrokes("escape");
    cx.update(|w, cx| {
        assert!(view.read(cx).panel.is_none());
        assert!(original.is_focused(w));
    });
}

#[gpui::test]
fn native_text_in_folder_editor(cx: &mut gpui::TestAppContext) {
    let (view, cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":""}));
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        let handle = view.read(cx).field_handles.borrow()["path"].clone();
        w.focus(&handle, cx);
        w.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("a b space c");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "ab c"));
    cx.simulate_keystrokes("left backspace");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "abc"));
}

#[gpui::test]
fn folder_editor_uses_clicked_row_and_visual_navigation(cx: &mut gpui::TestAppContext) {
    let (view, cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":"東京\nsecond\nthird"}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let field = cx.debug_bounds("field-path").unwrap();
    let left = field.left() + px(4.);
    cx.simulate_click(gpui::point(left, field.center().y), Default::default());
    cx.simulate_input("😀");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "東京\n😀second\nthird"));
    cx.simulate_keystrokes("end shift-home");
    cx.simulate_input("new");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "東京\nnew\nthird"));
    cx.simulate_keystrokes("home up shift-enter");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "\n東京\nnew\nthird"));
    cx.simulate_keystrokes("down end");
    cx.simulate_input("!");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "\n東京\nnew!\nthird"));
}

#[gpui::test]
fn path_enter_checks_session_before_submitting(cx: &mut gpui::TestAppContext) {
    let (view, cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("moveFile", json!({"path":"report.txt"}));
        s.view["scope"] = json!("previous");
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        let handle = view.read(cx).field_handles.borrow()["path"].clone();
        w.focus(&handle, cx);
        w.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("enter");
    view.update(cx, |s, _| {
        assert!(s.error.as_ref().unwrap().contains("Daemon changed"));
        assert_eq!(s.value("path"), "report.txt");
        s.view["scope"] = s.data["daemon"]["sessionId"].clone();
    });
    cx.simulate_keystrokes("enter");
    cx.update(|_, cx| assert!(view.read(cx).panel.is_none()));
}
