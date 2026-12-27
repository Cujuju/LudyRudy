//! Scrollbars matching the renderer's `::-webkit-scrollbar` rules in base.css.
use super::*;
use gpui::{
    Axis, Bounds, ContentMask, ElementId, Hitbox, HitboxBehavior, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, Pixels, RenderOnce, ScrollHandle, Window, canvas, fill,
};
use std::{cell::Cell, rc::Rc};

/// --scrollbar-size.
pub(crate) const SCROLLBAR: f32 = 10.;
// The renderer's transparent border around the thumb.
const INSET: f32 = 2.;
// Keeps the thumb easy to grab in very long lists.
const MIN_THUMB: f32 = 24.;

/// Thumb start and length for a track, both measured along the scroll axis.
fn thumb(track: f32, visible: f32, overflow: f32, offset: f32) -> (f32, f32) {
    let length = (track * visible / (visible + overflow)).clamp(MIN_THUMB.min(track), track);
    let start = (offset / overflow).clamp(0., 1.) * (track - length);
    (start, length)
}
/// The scroll offset that puts the thumb's start at `start`.
fn offset_at(start: f32, track: f32, length: f32, overflow: f32) -> f32 {
    if track <= length {
        return 0.;
    }
    (start / (track - length)).clamp(0., 1.) * overflow
}

#[derive(Clone, Default)]
struct State {
    handle: ScrollHandle,
    overflowing: Rc<Cell<bool>>,
    // Where the pointer grabbed the thumb, from the thumb's start.
    drag: Rc<Cell<Option<f32>>>,
}

/// A scroll container with a scrollbar that shows while its content overflows.
#[derive(IntoElement)]
pub(crate) struct Scroll {
    container: Stateful<Div>,
    axis: Axis,
    handle: Option<ScrollHandle>,
    // The container scrolls itself, rather than holding a virtual list.
    scrolls: bool,
    gutter: bool,
    color: Hsla,
}
impl Scroll {
    pub(crate) fn new(container: Stateful<Div>, axis: Axis, t: Theme) -> Self {
        Self {
            container,
            axis,
            handle: None,
            scrolls: true,
            gutter: true,
            color: t.hover,
        }
    }
    /// Scroll with an existing handle.
    pub(crate) fn handle(mut self, handle: &ScrollHandle) -> Self {
        self.handle = Some(handle.clone());
        self
    }
    /// Show the scrollbar of a virtual list inside `container`.
    pub(crate) fn list(container: Stateful<Div>, handle: &ScrollHandle, t: Theme) -> Self {
        let mut scroll = Self::new(container, Axis::Vertical, t).handle(handle);
        scroll.scrolls = false;
        scroll
    }
    /// Draw over the container's own padding instead of narrowing its content.
    pub(crate) fn overlay(mut self) -> Self {
        self.gutter = false;
        self
    }
}

struct Track {
    bounds: Bounds<Pixels>,
    thumb: Bounds<Pixels>,
    overflow: f32,
    hitbox: Hitbox,
}

fn along(point: gpui::Point<Pixels>, axis: Axis) -> f32 {
    f32::from(if axis == Axis::Vertical {
        point.y
    } else {
        point.x
    })
}

fn measure(handle: &ScrollHandle, axis: Axis, window: &mut Window) -> Option<Track> {
    let overflow = along(handle.max_offset(), axis);
    let scrolled = handle.bounds();
    // Clip to what is on screen, so a list wider than its viewport keeps its bar visible.
    let visible = scrolled.intersect(&window.content_mask().bounds);
    if overflow < 1. || visible.is_empty() {
        return None;
    }
    let vertical = axis == Axis::Vertical;
    let bounds = if vertical {
        Bounds::from_corners(
            gpui::point(visible.right() - px(SCROLLBAR), visible.top()),
            visible.bottom_right(),
        )
    } else {
        Bounds::from_corners(
            gpui::point(visible.left(), visible.bottom() - px(SCROLLBAR)),
            visible.bottom_right(),
        )
    };
    let extent = |b: Bounds<Pixels>| {
        f32::from(if vertical {
            b.size.height
        } else {
            b.size.width
        })
    };
    let (start, length) = thumb(
        extent(bounds),
        extent(scrolled),
        overflow,
        -along(handle.offset(), axis),
    );
    let mut thumb = bounds;
    if vertical {
        thumb.origin.y += px(start);
        thumb.size.height = px(length);
    } else {
        thumb.origin.x += px(start);
        thumb.size.width = px(length);
    }
    Some(Track {
        bounds,
        thumb,
        overflow,
        hitbox: window.insert_hitbox(bounds, HitboxBehavior::BlockMouseExceptScroll),
    })
}

fn listen(track: Track, state: State, axis: Axis, window: &mut Window) {
    let extent = move |b: Bounds<Pixels>| {
        f32::from(if axis == Axis::Vertical {
            b.size.height
        } else {
            b.size.width
        })
    };
    let (length, room, overflow) = (extent(track.thumb), extent(track.bounds), track.overflow);
    let start = along(track.bounds.origin, axis);
    let scroll = {
        let handle = state.handle.clone();
        move |offset: f32, window: &mut Window| {
            let mut next = handle.offset();
            let value = px(-offset.clamp(0., overflow));
            if axis == Axis::Vertical {
                next.y = value;
            } else {
                next.x = value;
            }
            handle.set_offset(next);
            window.refresh();
        }
    };
    let page = scroll.clone();
    let (drag, handle) = (state.drag.clone(), state.handle.clone());
    window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
        if !phase.bubble() || e.button != MouseButton::Left || !track.hitbox.is_hovered(window) {
            return;
        }
        let at = along(e.position, axis) - along(track.thumb.origin, axis);
        if (0. ..=length).contains(&at) {
            drag.set(Some(at));
        } else {
            let step = extent(handle.bounds());
            let now = -along(handle.offset(), axis);
            page(if at < 0. { now - step } else { now + step }, window);
        }
        cx.stop_propagation();
    });
    let drag = state.drag.clone();
    window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
        let Some(grab) = drag.get().filter(|_| phase.capture()) else {
            return;
        };
        if e.pressed_button != Some(MouseButton::Left) {
            drag.set(None);
            return;
        }
        let at = along(e.position, axis) - start - grab;
        scroll(offset_at(at, room, length, overflow), window);
        cx.stop_propagation();
    });
    let drag = state.drag;
    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
        if phase.capture() && drag.take().is_some() {
            cx.stop_propagation();
        }
    });
}

impl RenderOnce for Scroll {
    fn render(mut self, window: &mut Window, cx: &mut gpui::App) -> impl IntoElement {
        let axis = self.axis;
        let id = self.container.interactivity().element_id.clone();
        let key = ElementId::from((
            id.unwrap_or_else(|| "scroll".into()),
            if axis == Axis::Vertical {
                "bar-y"
            } else {
                "bar-x"
            },
        ));
        let mut state = window
            .use_keyed_state(key, cx, |_, _| State::default())
            .read(cx)
            .clone();
        if let Some(handle) = self.handle {
            state.handle = handle;
        }
        let gutter = self.gutter && state.overflowing.get();
        let color = self.color;
        let handle = state.handle.clone();
        let measured = state.clone();
        let bar = canvas(
            move |_, window, _| {
                let track = measure(&measured.handle, axis, window);
                // The gutter depends on this frame's layout, so a change needs another frame.
                if measured.overflowing.replace(track.is_some()) != track.is_some() {
                    window.request_animation_frame();
                }
                track
            },
            move |_, track, window, _| {
                let Some(track) = track else { return };
                let shape = track.thumb.dilate(px(-INSET));
                let mask = ContentMask {
                    bounds: track.bounds,
                };
                window.with_content_mask(Some(mask), |window| {
                    window.paint_quad(fill(shape, color).corner_radii(px(SCROLLBAR / 2. - INSET)));
                });
                listen(track, state, axis, window);
            },
        )
        // Without insets it stays inside the padding, which GPUI would otherwise count as overflow.
        .absolute()
        .size_0();
        let container = match (self.scrolls, axis) {
            (true, Axis::Vertical) => self.container.overflow_y_scroll().track_scroll(&handle),
            (true, Axis::Horizontal) => self.container.overflow_x_scroll().track_scroll(&handle),
            (false, _) => self.container,
        };
        container
            .when(gutter && self.scrolls, |d| d.scrollbar_width(px(SCROLLBAR)))
            .when(gutter && !self.scrolls, |d| d.pr(px(SCROLLBAR)))
            .child(bar)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thumb_covers_the_visible_share_and_reaches_both_ends() {
        assert_eq!(thumb(200., 200., 200., 0.), (0., 100.));
        assert_eq!(thumb(200., 200., 200., 200.), (100., 100.));
        assert_eq!(thumb(200., 200., 100_000., 0.).1, MIN_THUMB);
        assert_eq!(thumb(10., 10., 90., 90.), (0., 10.));
    }
    #[test]
    fn dragging_inverts_the_thumb_position() {
        for offset in [0., 37., 150., 300.] {
            let (start, length) = thumb(200., 200., 300., offset);
            assert!((offset_at(start, 200., length, 300.) - offset).abs() < 0.01);
        }
        assert_eq!(offset_at(500., 200., 80., 300.), 300.);
        assert_eq!(offset_at(5., 10., 10., 300.), 0.);
    }
}
