use super::*;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows::Win32::{
    Foundation::{COLORREF, HWND, POINT, RECT},
    UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetCursorPos, GetWindowLongW, GetWindowRect, LWA_ALPHA,
        SetLayeredWindowAttributes, SetWindowLongW, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    },
};

pub(in crate::notice) fn hwnd(w: &Window) -> Option<HWND> {
    match HasWindowHandle::window_handle(w).ok()?.as_raw() {
        RawWindowHandle::Win32(raw) => Some(HWND(raw.hwnd.get() as *mut _)),
        _ => None,
    }
}

/// The pointer in window coordinates, wherever it is on screen.
pub(super) fn pointer(w: &Window) -> Option<Point<Pixels>> {
    let (mut cursor, mut frame) = (POINT::default(), RECT::default());
    // The window is alive for this call on its UI thread.
    unsafe {
        GetCursorPos(&mut cursor).ok()?;
        GetWindowRect(hwnd(w)?, &mut frame).ok()?;
    }
    let scale = w.scale_factor();
    Some(gpui::point(
        px((cursor.x - frame.left) as f32 / scale),
        px((cursor.y - frame.top) as f32 / scale),
    ))
}

pub(in crate::notice) fn set_click_through(w: &Window, on: bool) {
    let Some(hwnd) = hwnd(w) else { return };
    // Windows skips a window for hit testing only when it has both styles.
    let flags = (WS_EX_TRANSPARENT | WS_EX_LAYERED).0;
    // The window is alive for this call on its UI thread.
    unsafe {
        let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let next = if on { style | flags } else { style & !flags };
        SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
        if on {
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), u8::MAX, LWA_ALPHA);
        }
    }
}
