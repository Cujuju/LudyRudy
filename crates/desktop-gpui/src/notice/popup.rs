use super::*;
use gpui::{Pixels, WindowBackgroundAppearance, WindowKind, point, size};

// Layout constants aligned with @cujuju/electron-notices/src/styles/surface-and-tray.css.
pub(super) const EDGE: f32 = 12.;
pub(super) const GAP: f32 = 8.;
/// Transparent shadow space on platforms with click-through support.
pub(super) const SHADOW_ROOM: f32 = if cfg!(any(windows, target_os = "macos", target_os = "linux"))
{
    EDGE
} else {
    0.
};
pub(super) const CARD_WIDTH: f32 = 320.;
// The console is 400px and its header 22px, both plus their borders.
pub(super) const CONSOLE_WIDTH: f32 = 402.;
pub(super) const HEADER: f32 = 23.;
pub(super) const LINE: f32 = 22.;
pub(super) const TRAY_MORE_HEIGHT: f32 = 18.;

// Tray card inner geometry: 14px horizontal padding, 1px border, 24px glyph, 10px gap.
const CARD_PAD_X: f32 = 14.;
const CARD_PAD_Y: f32 = 10.;
const CARD_BORDER: f32 = 1.;
const GLYPH_SIZE: f32 = 24.;
const GLYPH_GAP: f32 = 10.;
const TITLE_BODY_GAP: f32 = 3.;
// 1.3 times the 13px and 11px text, in whole pixels.
pub(super) const TITLE_LINE_HEIGHT: f32 = 17.;
pub(super) const BODY_LINE_HEIGHT: f32 = 14.;
const TITLE_CHAR_WIDTH: f32 = 7.2;
const BODY_CHAR_WIDTH: f32 = 6.2;
const TEXT_COL_WIDTH: f32 = CARD_WIDTH - 2. * (CARD_PAD_X + CARD_BORDER) - GLYPH_SIZE - GLYPH_GAP;

fn wrapped_lines(text: &str, max_width: f32, char_width: f32) -> usize {
    if text.is_empty() {
        return 0;
    }
    let cols = (max_width / char_width).floor().max(1.) as usize;
    let mut lines = 0;
    for paragraph in text.split('\n') {
        if paragraph.is_empty() {
            lines += 1;
            continue;
        }
        let mut current = 0usize;
        let mut para_lines = 1usize;
        for word in paragraph.split_whitespace() {
            let word_len = word.chars().count();
            if current == 0 {
                if word_len <= cols {
                    current = word_len;
                } else {
                    let extra = (word_len - 1) / cols;
                    para_lines += extra;
                    current = word_len - extra * cols;
                }
            } else if current + 1 + word_len <= cols {
                current += 1 + word_len;
            } else {
                para_lines += 1;
                if word_len <= cols {
                    current = word_len;
                } else {
                    let extra = (word_len - 1) / cols;
                    para_lines += extra;
                    current = word_len - extra * cols;
                }
            }
        }
        lines += para_lines;
    }
    lines.max(1)
}

pub(super) fn estimate_tray_card_height(title: &str, body: &str) -> f32 {
    let title_lines = wrapped_lines(title, TEXT_COL_WIDTH, TITLE_CHAR_WIDTH).max(1) as f32;
    let body_lines = wrapped_lines(body, TEXT_COL_WIDTH, BODY_CHAR_WIDTH) as f32;
    let text_height = title_lines * TITLE_LINE_HEIGHT
        + if body_lines > 0. {
            TITLE_BODY_GAP + body_lines * BODY_LINE_HEIGHT
        } else {
            0.
        };
    (text_height.max(GLYPH_SIZE) + 2. * (CARD_PAD_Y + CARD_BORDER)).ceil()
}

pub(super) fn place(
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
    let max_width = if f32::from(area.size.width) > 2. * inset {
        area.size.width - px(2. * inset)
    } else {
        area.size.width
    };
    let max_height = if f32::from(area.size.height) > 2. * inset {
        area.size.height - px(2. * inset)
    } else {
        area.size.height
    };
    let width = px(width).min(max_width);
    let height = px(height).min(max_height);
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
        let cfg = self.queue.config();
        self.live().count().min(if cfg.style == Style::Console {
            cfg.console_lines
        } else {
            cfg.tray_visible
        })
    }
    pub(super) fn tray_cards(&self) -> (usize, &[Item]) {
        let items = self.queue.items();
        let hidden = items.len().saturating_sub(self.queue.config().tray_visible);
        (hidden, &items[hidden..])
    }
    pub(super) fn estimate_tray_height(&self) -> f32 {
        let (hidden, cards) = self.tray_cards();
        let more = (hidden > 0).then_some(TRAY_MORE_HEIGHT);
        let rows = cards.len() + usize::from(hidden > 0);
        let heights = cards.iter().map(|item| {
            estimate_tray_card_height(&item.notice.input.title, &item.notice.input.body)
        });
        heights.chain(more).sum::<f32>() + GAP * rows.saturating_sub(1) as f32
    }
    fn bounds(&mut self, cx: &App) -> Option<Bounds<Pixels>> {
        if self.queue.config().delivery == Delivery::System {
            return None;
        }
        let n = self.shown();
        let mut position = string(&self.config["position"]);
        let (width, height, inset) = match string(&self.config["style"]) {
            "drip" => {
                position = "top-center";
                match self.queue.drip() {
                    Drip::Open => (340., 52., 0.),
                    Drip::Chip => (200., 26., 0.),
                    Drip::Lip => (120., 8., 0.),
                    Drip::Hidden => return None,
                }
            }
            "console" if n == 0 => return None,
            "console" => (CONSOLE_WIDTH, HEADER + n as f32 * LINE + 2., EDGE),
            _ if self.queue.items().is_empty() => return None,
            _ => {
                let height = self
                    .measured_tray_height
                    .filter(|(rev, _)| *rev == self.tray_revision)
                    .map(|(_, h)| h)
                    .unwrap_or_else(|| self.estimate_tray_height());
                (CARD_WIDTH, height, EDGE)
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
        // The drip hangs from the screen edge and has no shadow.
        Some(if inset > 0. {
            bounds.dilate(px(SHADOW_ROOM))
        } else {
            bounds
        })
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
            if self.queue.paused() {
                self.hover(false, cx);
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
            // macOS shows it once its overlay behavior is set.
            show: !cfg!(target_os = "macos"),
            is_movable: false,
            is_resizable: false,
            is_minimizable: false,
            ..Default::default()
        };
        let open = cx.open_window(options, move |w, _| {
            #[cfg(windows)]
            {
                position_popup(w, bounds, true);
                pointer::set_click_through(w, true);
            }
            #[cfg(target_os = "macos")]
            pointer::show_overlay(w);
            w.set_window_title("LudyRudy notifications");
            #[cfg(target_os = "linux")]
            shape::apply(w, &[]);
            view
        });
        cx.spawn(async move |this, cx| {
            let result = open.await;
            let _ = this.update(cx, |s, cx| {
                s.opening = false;
                match result {
                    Ok(window) => {
                        s.window = Some((window.into(), bounds));
                        #[cfg(any(windows, target_os = "macos"))]
                        s.track_pointer(window.into(), cx);
                        s.reposition(cx);
                    }
                    Err(error) => {
                        log::error!("Could not open notification window: {error}");
                        if s.queue.config().delivery == Delivery::Overlay {
                            for item in s.live() {
                                system(&item.notice, cx)
                            }
                        }
                        s.queue.destroy();
                        s.timer = None;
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
        .update(cx, |_, w, cx| {
            let ok = position_popup(w, b, false);
            // GPUI drops the resize event sent during this update, which would keep the old layout size.
            w.bounds_changed(cx);
            ok
        })
        .unwrap_or(false)
}

#[cfg(windows)]
fn position_popup(w: &Window, b: Bounds<Pixels>, initial: bool) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GWL_STYLE, GetWindowLongW, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SetWindowLongW, SetWindowPos, WS_CAPTION, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    };
    let Some(hwnd) = pointer::hwnd(w) else {
        return false;
    };
    let scale = |n: Pixels, factor: f32| (f32::from(n) * factor).round() as i32;
    let factor = w.scale_factor();
    // The borrowed HWND stays alive throughout this call on its UI thread.
    unsafe {
        let mut flags = SWP_NOACTIVATE;
        if initial {
            // GPUI creates an overlapped window with non-client borders even for PopUp.
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(
                hwnd,
                GWL_STYLE,
                ((style & !WS_CAPTION.0) | WS_POPUP.0) as i32,
            );
            let extended = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            SetWindowLongW(
                hwnd,
                GWL_EXSTYLE,
                (extended | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as i32,
            );
            flags |= SWP_FRAMECHANGED;
        }
        let ok = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            scale(b.left(), factor),
            scale(b.top(), factor),
            scale(b.size.width, factor),
            scale(b.size.height, factor),
            flags,
        )
        .is_ok();
        // Re-apply if moving across mixed-DPI monitors updated the window's scale factor.
        let after = w.scale_factor();
        if ok && (after - factor).abs() > f32::EPSILON {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                scale(b.left(), after),
                scale(b.top(), after),
                scale(b.size.width, after),
                scale(b.size.height, after),
                SWP_NOACTIVATE,
            );
        }
        ok
    }
}

#[cfg(target_os = "macos")]
fn reposition_window(window: gpui::AnyWindowHandle, b: Bounds<Pixels>, cx: &mut App) -> bool {
    let Some(display) = cx.primary_display() else {
        return false;
    };
    window
        .update(cx, |_, w, _| w.set_bounds(b, Some(display.id())))
        .is_ok()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn reposition_window(_: gpui::AnyWindowHandle, _: Bounds<Pixels>, _: &mut App) -> bool {
    // Recreate at the new origin on platforms without a GPUI positioning API.
    false
}
