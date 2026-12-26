use super::*;
use gpui::{Pixels, WindowBackgroundAppearance, WindowKind, point, size};

pub(super) const EDGE: f32 = 12.;
pub(super) const GAP: f32 = 8.;
pub(super) const CARD: f32 = 68.;
pub(super) const HEADER: f32 = 24.;
pub(super) const LINE: f32 = 22.;

fn place(
    screen: Bounds<Pixels>,
    area: Bounds<Pixels>,
    position: &str,
    width: f32,
    height: f32,
    inset: f32,
) -> (bool, Bounds<Pixels>) {
    let top = if position == "auto" {
        area.top() > screen.top()
    } else {
        position.starts_with("top")
    };
    let left = if position == "auto" {
        area.left() > screen.left()
    } else {
        position.ends_with("left")
    };
    let width = px(width).min(area.size.width);
    let height = px(height).min(area.size.height);
    let dx = (area.size.width - width).min(px(inset));
    let dy = (area.size.height - height).min(px(inset));
    let x = if position.ends_with("center") {
        area.left() + ((area.size.width - width) * 0.5).round()
    } else if left {
        area.left() + dx
    } else {
        area.right() - width - dx
    };
    let y = if top {
        area.top() + dy
    } else {
        area.bottom() - height - dy
    };
    (top, Bounds::new(point(x, y), size(width, height)))
}

impl Overlay {
    pub(super) fn shown(&self) -> usize {
        let key = if self.config["style"] == "console" {
            "consoleLines"
        } else {
            "trayVisible"
        };
        self.items
            .len()
            .min(self.config[key].as_u64().unwrap_or(3) as usize)
    }
    fn bounds(&mut self, cx: &App) -> Option<Bounds<Pixels>> {
        if self.config["delivery"] == "system" {
            return None;
        }
        let n = self.shown() as f32;
        let mut position = string(&self.config["position"]);
        let (width, height, inset) = match string(&self.config["style"]) {
            "drip" => {
                position = "top-center";
                if self.settle.is_some() && n > 0. {
                    (340., 52., 0.)
                } else if self.items.back().is_some_and(|i| i.remaining.is_none()) {
                    (200., 26., 0.)
                } else if self.config["dripLip"] == true {
                    (120., 8., 0.)
                } else {
                    return None;
                }
            }
            _ if n == 0. => return None,
            "console" => (400., HEADER + n * LINE, EDGE),
            _ => {
                let more = if self.items.len() > self.shown() {
                    HEADER + GAP
                } else {
                    0.
                };
                (320., n * CARD + (n - 1.) * GAP + more, EDGE)
            }
        };
        let display = cx.primary_display()?;
        let (top, bounds) = place(
            display.bounds(),
            display.visible_bounds(),
            position,
            width,
            height,
            inset,
        );
        self.top = top;
        Some(bounds)
    }
    pub(super) fn reposition(&mut self, cx: &mut Context<Self>) {
        if self.opening {
            return;
        }
        let bounds = self.bounds(cx);
        if let Some((window, previous)) = self.window.take() {
            if let Some(next) = bounds
                && (next == previous || reposition_window(window, next, cx))
            {
                self.window = Some((window, next));
                return;
            }
            let _ = window.update(cx, |_, w, _| w.remove_window());
            if self.paused {
                self.paused = false;
                self.refresh(cx);
                return;
            }
        }
        let Some(bounds) = bounds else { return };
        self.opening = true;
        let view = cx.entity();
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            kind: WindowKind::PopUp,
            window_background: WindowBackgroundAppearance::Transparent,
            titlebar: None,
            focus: false,
            show: true,
            is_movable: false,
            is_resizable: false,
            is_minimizable: false,
            ..Default::default()
        };
        let open = cx.open_window(options, move |w, _| {
            #[cfg(windows)]
            position_popup(w, bounds, true);
            w.set_window_title("LudyRudy notifications");
            view
        });
        cx.spawn(async move |this, cx| {
            let result = open.await;
            let _ = this.update(cx, |s, cx| {
                s.opening = false;
                match result {
                    Ok(window) => {
                        s.window = Some((window.into(), bounds));
                        s.reposition(cx);
                    }
                    Err(error) => {
                        log::error!("Could not open notification window: {error}");
                        if s.config["delivery"] == "overlay" {
                            for item in &s.items {
                                item.system(cx)
                            }
                        }
                        s.items.clear();
                        s.timer = None;
                        s.paused = false;
                    }
                }
            });
        })
        .detach();
    }
}

// GPUI's Windows resize can activate the window. Keep the current foreground application.
#[cfg(windows)]
fn reposition_window(window: gpui::AnyWindowHandle, b: Bounds<Pixels>, cx: &mut App) -> bool {
    window
        .update(cx, |_, w, _| position_popup(w, b, false))
        .unwrap_or(false)
}

#[cfg(windows)]
fn position_popup(w: &Window, b: Bounds<Pixels>, initial: bool) -> bool {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            GWL_EXSTYLE, GWL_STYLE, GetWindowLongW, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOZORDER,
            SetWindowLongW, SetWindowPos, WS_CAPTION, WS_EX_NOACTIVATE, WS_POPUP,
        },
    };
    let Ok(handle) = HasWindowHandle::window_handle(w) else {
        return false;
    };
    let RawWindowHandle::Win32(raw) = handle.as_raw() else {
        return false;
    };
    let scale = |n: Pixels| (f32::from(n) * w.scale_factor()).round() as i32;
    // The borrowed HWND stays alive throughout this call on its UI thread.
    unsafe {
        let hwnd = HWND(raw.hwnd.get() as *mut _);
        let mut flags = SWP_NOACTIVATE | SWP_NOZORDER;
        if initial {
            // GPUI creates an overlapped window with non-client borders even for PopUp.
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(
                hwnd,
                GWL_STYLE,
                ((style & !WS_CAPTION.0) | WS_POPUP.0) as i32,
            );
            let extended = GetWindowLongW(hwnd, GWL_EXSTYLE);
            SetWindowLongW(hwnd, GWL_EXSTYLE, extended | WS_EX_NOACTIVATE.0 as i32);
            flags |= SWP_FRAMECHANGED;
        }
        SetWindowPos(
            hwnd,
            None,
            scale(b.left()),
            scale(b.top()),
            scale(b.size.width),
            scale(b.size.height),
            flags,
        )
        .is_ok()
    }
}

#[cfg(not(windows))]
fn reposition_window(_: gpui::AnyWindowHandle, _: Bounds<Pixels>, _: &mut App) -> bool {
    // Recreate at the new origin on platforms without a GPUI positioning API.
    false
}
