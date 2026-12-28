//! The macOS menu bar.
use super::objc::{ObjcBool, Object, Selector, application, selector, send};
use super::*;
use cujuju_ui::input;
use gpui::{KeyBinding, Menu, MenuItem, OsAction, SystemMenuType, WindowHandle, actions};
use std::ffi::CStr;

actions!(
    ludyrudy,
    [
        About, Hide, HideOthers, ShowAll, Quit, Open, Minimize, Close
    ]
);

/// Run `f` on the desktop once GPUI has released the window that dispatched the action.
fn on_desktop<A: gpui::Action>(
    handle: WindowHandle<Desktop>,
    cx: &mut App,
    f: fn(&mut Desktop, &mut Window, &mut Context<Desktop>),
) {
    cx.on_action(move |_: &A, cx| cx.defer(move |cx| drop(handle.update(cx, f))));
}

/// Send `action` to the focused window, which can be a system panel such as About.
fn on_focused<A: gpui::Action>(cx: &mut App, action: &'static CStr) {
    cx.on_action(move |_: &A, cx| {
        // AppKit calls back into GPUI, so send it without borrowing the app.
        cx.spawn(async move |_| unsafe {
            let nobody: Object = std::ptr::null_mut();
            send!(
                application(), c"sendAction:to:from:",
                selector(action) => Selector, nobody => Object, nobody => Object; ObjcBool
            );
        })
        .detach();
    });
}

pub fn install(handle: WindowHandle<Desktop>, cx: &mut App) {
    cx.on_action(|_: &About, cx| {
        // The panel takes focus from our window, so open it without borrowing the app.
        cx.spawn(async |_| unsafe {
            let sender: Object = std::ptr::null_mut();
            send!(application(), c"orderFrontStandardAboutPanel:", sender => Object; ());
        })
        .detach();
    });
    cx.on_action(|_: &Hide, cx| cx.hide());
    cx.on_action(|_: &HideOthers, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAll, cx| cx.unhide_other_apps());
    on_desktop::<Quit>(handle, cx, |s, _, cx| s.shutdown(false, cx));
    on_desktop::<Open>(handle, cx, |_, w, cx| activate(w, cx));
    on_focused::<Minimize>(cx, c"performMiniaturize:");
    on_focused::<Close>(cx, c"performClose:");
    cx.bind_keys([
        KeyBinding::new("cmd-h", Hide, None),
        KeyBinding::new("alt-cmd-h", HideOthers, None),
        KeyBinding::new("cmd-q", Quit, None),
        KeyBinding::new("cmd-m", Minimize, None),
        KeyBinding::new("cmd-w", Close, None),
    ]);
    cx.set_menus([
        Menu::new("LudyRudy").items([
            MenuItem::action("About LudyRudy", About),
            MenuItem::separator(),
            MenuItem::os_submenu("Services", SystemMenuType::Services),
            MenuItem::separator(),
            MenuItem::action("Hide LudyRudy", Hide),
            MenuItem::action("Hide Others", HideOthers),
            MenuItem::action("Show All", ShowAll),
            MenuItem::separator(),
            MenuItem::action("Quit LudyRudy", Quit),
        ]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", input::Undo, OsAction::Undo),
            MenuItem::os_action("Redo", input::Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", input::Cut, OsAction::Cut),
            MenuItem::os_action("Copy", input::Copy, OsAction::Copy),
            MenuItem::os_action("Paste", input::Paste, OsAction::Paste),
            MenuItem::separator(),
            MenuItem::os_action("Select All", input::SelectAll, OsAction::SelectAll),
        ]),
        Menu::new("Window").items([
            MenuItem::action("Open LudyRudy", Open),
            MenuItem::action("Minimize", Minimize),
            MenuItem::action("Close Window", Close),
        ]),
    ]);
}

#[gpui::test]
fn edit_commands_follow_editor_focus(cx: &mut gpui::TestAppContext) {
    use gpui::Focusable;
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| s.navigate("Logs", cx));
    cx.update(|w, cx| {
        install(w.window_handle().downcast().unwrap(), cx);
        w.draw(cx).clear(cx);
        let menus = cx.get_menus().unwrap();
        let edit = menus.iter().find(|menu| menu.name == "Edit").unwrap();
        let commands: Vec<_> = edit
            .items
            .iter()
            .filter_map(|item| match item {
                MenuItem::Action {
                    name,
                    action,
                    os_action,
                    ..
                } => Some((name.as_ref(), action.as_ref(), *os_action)),
                _ => None,
            })
            .collect();
        let desktop = app.read(cx);
        let editor = desktop.editors.borrow()["log-search"].input.clone();
        w.focus(&desktop.focus.clone(), cx);
        for (name, action, _) in &commands {
            assert!(!w.is_action_available(*action, cx), "{name}");
        }

        w.focus(&editor.focus_handle(cx), cx);
        let expected = [
            ("Undo", "cmd-z", OsAction::Undo),
            ("Redo", "cmd-shift-z", OsAction::Redo),
            ("Cut", "cmd-x", OsAction::Cut),
            ("Copy", "cmd-c", OsAction::Copy),
            ("Paste", "cmd-v", OsAction::Paste),
            ("Select All", "cmd-a", OsAction::SelectAll),
        ];
        assert_eq!(commands.len(), expected.len());
        for ((name, action, os_action), (label, key, native)) in commands.into_iter().zip(expected)
        {
            assert_eq!(name, label);
            assert!(os_action == Some(native), "{name}");
            assert!(w.is_action_available(action, cx), "{name}");
            let bindings = w.bindings_for_action(action);
            assert_eq!(bindings.len(), 1, "{name}");
            assert_eq!(bindings[0].keystrokes().len(), 1, "{name}");
            assert_eq!(
                bindings[0].keystrokes()[0].inner(),
                &gpui::Keystroke::parse(key).unwrap()
            );
        }
    });
}
