//! Lets clicks through the notice window everywhere except on its cards.
//! GPUI's own input regions only work on Wayland.
use super::*;
use gpui::{Bounds, Pixels, Point};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub(super) use mac::*;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub(super) use win::*;

// A window that ignores the mouse gets no mouse events, so the pointer is polled.
const POLL: Duration = Duration::from_millis(40);

pub(super) fn over(pointer: Point<Pixels>, targets: &[Bounds<Pixels>]) -> bool {
    targets.iter().any(|target| target.contains(&pointer))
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
