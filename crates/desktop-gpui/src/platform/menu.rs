//! The macOS menu bar. Editors own their editing commands, so there is no Edit menu yet.
use super::objc::{ObjcBool, Object, Selector, application, selector, send};
use super::*;
use gpui::{KeyBinding, Menu, MenuItem, SystemMenuType, WindowHandle, actions};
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
        Menu::new("Window").items([
            MenuItem::action("Open LudyRudy", Open),
            MenuItem::action("Minimize", Minimize),
            MenuItem::action("Close Window", Close),
        ]),
    ]);
}
