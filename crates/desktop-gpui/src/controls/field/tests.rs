use super::*;

#[gpui::test]
fn vault_editor_composes_privately_and_drops_closed_state(cx: &mut gpui::TestAppContext) {
    use gpui::EntityInputHandler;
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.open_vault("gdrive", &Value::Null);
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let editor = app.read_with(cx, |s, _| s.editors.borrow()["password"].input.clone());
    cx.update(|w, cx| {
        editor.update(cx, |input, cx| {
            w.focus(&input.focus_handle(cx), cx);
            input.replace_text_in_range(None, "a😀", w, cx);
            input.replace_and_mark_text_in_range(None, "あ", Some(1..1), w, cx);
            assert_eq!(input.marked_text_range(w, cx), Some(3..4));
            input.replace_text_in_range(None, "東京", w, cx);
            assert_eq!(input.marked_text_range(w, cx), None);
            assert_eq!(input.selection_utf16(), 5..5);
            assert!(input.text_for_range(0..5, &mut None, w, cx).is_none());
        });
    });
    app.update(cx, |s, cx| {
        assert_eq!(s.value("password"), "a😀東京");
        s.view["revealed"] = json!({"password":true});
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        editor.update(cx, |input, cx| {
            assert_eq!(
                input.text_for_range(0..5, &mut None, w, cx).as_deref(),
                Some("a😀東京")
            );
            assert_eq!(input.selection_utf16(), 5..5);
        });
    });
    app.update(cx, |s, cx| {
        s.open_vault("gdrive", &Value::Null);
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        editor.update(cx, |input, cx| input.insert("old", w, cx));
    });
    app.read_with(cx, |s, cx| {
        assert!(s.value("password").is_empty());
        assert!(
            s.editors.borrow()["password"]
                .input
                .read(cx)
                .text()
                .is_empty()
        );
    });
}

#[gpui::test]
fn search_field_follows_external_resets_without_restoring_old_undo_history(
    cx: &mut gpui::TestAppContext,
) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| s.navigate("Logs", cx));
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let center = cx.debug_bounds("field-log-search").unwrap().center();
    cx.simulate_click(center, Default::default());
    cx.simulate_input("test");
    app.update(cx, |s, cx| {
        assert_eq!(s.value("log-search"), "test");
        s.fields.remove("log-search");
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    cx.simulate_keystrokes(if cfg!(target_os = "macos") {
        "cmd-z"
    } else {
        "ctrl-z"
    });
    app.read_with(cx, |s, cx| {
        assert!(s.value("log-search").is_empty());
        assert!(
            s.editors.borrow()["log-search"]
                .input
                .read(cx)
                .text()
                .is_empty()
        );
    });
}

#[gpui::test]
fn folder_editor_wraps_without_adding_line_breaks(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let path = "example folder ".repeat(9);
    app.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":path}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let field = cx.debug_bounds("field-path").unwrap();
    cx.simulate_click(
        gpui::point(field.left() + px(4.), field.center().y),
        Default::default(),
    );
    cx.simulate_keystrokes("home");
    cx.simulate_input("X");
    app.read_with(cx, |s, _| {
        let value = s.value("path");
        assert_eq!(value.replace('X', ""), path);
        assert!(value.contains(" X"), "{value:?}");
    });
}

#[gpui::test]
fn search_paste_discards_control_characters(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| s.navigate("Logs", cx));
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let center = cx.debug_bounds("field-log-search").unwrap().center();
    cx.simulate_click(center, Default::default());
    cx.update(|_, cx| {
        cx.write_clipboard(
            gpui::ClipboardKind::Standard,
            gpui::ClipboardItem::new_string("a\tb\r\nc".into()),
        )
    });
    cx.simulate_keystrokes(if cfg!(target_os = "macos") {
        "cmd-v"
    } else {
        "ctrl-v"
    });
    app.read_with(cx, |s, _| assert_eq!(s.value("log-search"), "abc"));
}

#[gpui::test]
fn rendering_preserves_raw_field_values_until_edited(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":"a\rb"}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.update(cx, |s, cx| {
        assert_eq!(s.value("path"), "a\rb");
        s.fields.insert("path".into(), "c\r\nd".into());
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.read_with(cx, |s, _| assert_eq!(s.value("path"), "c\r\nd"));
    let handle = app.read_with(cx, |s, _| s.field_handles.borrow()["path"].clone());
    cx.update(|w, cx| {
        w.focus(&handle, cx);
        w.draw(cx).clear(cx);
    });
    cx.simulate_input("!");
    app.read_with(cx, |s, _| assert_eq!(s.value("path"), "c\nd!"));
}

#[gpui::test]
fn provider_change_replaces_editors_even_when_values_match(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.select_provider("ftp");
        let _ = s.field("param.pass", "", true, cx);
        let old = s.editors.borrow()["param.pass"].input.clone();
        let _ = s.field("targetPath", "", false, cx);
        s.select_provider("sftp");
        let _ = s.field("param.pass", "", true, cx);
        assert_ne!(s.editors.borrow()["param.pass"].input, old);
        assert!(!s.editors.borrow().contains_key("targetPath"));
    });
}

#[gpui::test]
fn single_line_display_does_not_replace_multiline_source(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.open_vault("gdrive", &Value::Null);
        s.fields.insert("password".into(), "a\nb".into());
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.read_with(cx, |s, cx| {
        assert_eq!(s.editors.borrow()["password"].input.read(cx).text(), "a b");
        assert_eq!(s.value("password"), "a\nb");
    });
}
