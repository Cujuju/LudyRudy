use super::*;

fn native_window(w: &Window) -> Option<windows::Win32::Foundation::HWND> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match HasWindowHandle::window_handle(w).ok()?.as_raw() {
        RawWindowHandle::Win32(raw) => {
            Some(windows::Win32::Foundation::HWND(raw.hwnd.get() as *mut _))
        }
        _ => None,
    }
}
pub(super) fn show(w: &Window, mode: windows::Win32::UI::WindowsAndMessaging::SHOW_WINDOW_CMD) {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, SW_RESTORE, SW_SHOW, ShowWindow};
    if let Some(hwnd) = native_window(w) {
        // The native handle is borrowed for this call on the window's thread.
        unsafe {
            let mode = if mode == SW_SHOW && IsIconic(hwnd).as_bool() {
                SW_RESTORE
            } else {
                mode
            };
            let _ = ShowWindow(hwnd, mode);
        }
    }
}
pub fn observe_minimize(w: &mut Window, cx: &mut Context<Desktop>) {
    use windows::Win32::UI::WindowsAndMessaging::IsIconic;
    cx.observe_window_visibility(w, |s, visibility, w, cx| {
        // GPUI also marks occluded windows hidden. Only minimize when Windows confirms it.
        if !visibility.is_visible()
            && s.tray.is_some()
            && s.data["settings"]["general"]["minimizeToTray"] == true
            && native_window(w).is_some_and(|hwnd| unsafe { IsIconic(hwnd).as_bool() })
        {
            hide(w, cx);
        }
    })
    .detach();
}
