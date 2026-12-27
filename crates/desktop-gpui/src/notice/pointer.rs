//! Lets clicks through the notice window everywhere except on its cards.
//! GPUI's own input regions only work on Wayland.
use super::*;
use gpui::{Bounds, Pixels, Point};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows::Win32::{
    Foundation::{COLORREF, HWND, POINT, RECT},
    UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetCursorPos, GetWindowLongW, GetWindowRect, LWA_ALPHA,
        SetLayeredWindowAttributes, SetWindowLongW, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    },
};

// A window that ignores the mouse gets no mouse events, so the pointer is polled.
const POLL: Duration = Duration::from_millis(40);

pub(super) fn hwnd(w: &Window) -> Option<HWND> {
    match HasWindowHandle::window_handle(w).ok()?.as_raw() {
        RawWindowHandle::Win32(raw) => Some(HWND(raw.hwnd.get() as *mut _)),
        _ => None,
    }
}

pub(super) fn over(pointer: Point<Pixels>, targets: &[Bounds<Pixels>]) -> bool {
    targets.iter().any(|target| target.contains(&pointer))
}

/// The pointer in window coordinates, wherever it is on screen.
fn pointer(w: &Window) -> Option<Point<Pixels>> {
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

pub(super) fn set_click_through(w: &Window, on: bool) {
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

impl Overlay {
    /// Follow the pointer for as long as `window` is open.
    pub(super) fn track_pointer(&mut self, window: gpui::AnyWindowHandle, cx: &mut Context<Self>) {
        let targets = self.targets.clone();
        self.pointer = Some(cx.spawn(async move |this, cx| {
            let mut was_over = false;
            loop {
                let Ok(now_over) = window.update(cx, |_, w, _| {
                    let now = pointer(w).is_some_and(|p| over(p, &targets.borrow()));
                    if now != was_over {
                        set_click_through(w, !now);
                    }
                    now
                }) else {
                    return;
                };
                if now_over != was_over {
                    was_over = now_over;
                    if this.update(cx, |s, cx| s.hover(now_over, cx)).is_err() {
                        return;
                    }
                }
                cx.background_executor().timer(POLL).await;
            }
        }));
    }
}
