use super::*;
use gpui::{DisplayId, Pixels, point, size};
use serde::{Deserialize, Serialize};

pub const MIN_WIDTH: f32 = 760.;
pub const MIN_HEIGHT: f32 = 520.;
const SAVE_DELAY: Duration = Duration::from_millis(400);

#[derive(Serialize, Deserialize)]
struct Placement {
    width: i32,
    height: i32,
    x: Option<i32>,
    y: Option<i32>,
    #[serde(default)]
    maximized: bool,
}

impl Placement {
    fn restore(self, cx: &App) -> Option<(WindowBounds, Option<DisplayId>)> {
        if (self.width as f32) < MIN_WIDTH || (self.height as f32) < MIN_HEIGHT {
            return None;
        }
        let size = size(px(self.width as f32), px(self.height as f32));
        let mut bounds = Bounds::centered(None, size, cx);
        let mut display_id = None;
        if let (Some(x), Some(y)) = (self.x, self.y) {
            let origin = point(px(x as f32), px(y as f32));
            if let Some(display) = cx.displays().into_iter().find(|d| {
                let area = d.visible_bounds();
                origin.x >= area.left()
                    && origin.x < area.right()
                    && origin.y >= area.top()
                    && origin.y < area.bottom()
            }) {
                bounds.origin = origin;
                display_id = Some(display.id());
            }
        }
        let window_bounds = if self.maximized {
            WindowBounds::Maximized(bounds)
        } else {
            WindowBounds::Windowed(bounds)
        };
        Some((window_bounds, display_id))
    }
}

pub fn load(demo: bool, cx: &App) -> (WindowBounds, Option<DisplayId>) {
    if demo {
        return (
            WindowBounds::centered(None, size(px(1280.), px(860.)), cx),
            None,
        );
    }
    profile::window_state()
        .and_then(|v| serde_json::from_value::<Placement>(v).ok())
        .and_then(|state| state.restore(cx))
        .unwrap_or_else(|| {
            (
                WindowBounds::centered(None, size(px(1120.), px(760.)), cx),
                None,
            )
        })
}

fn save(bounds: WindowBounds) {
    let normal = bounds.get_bounds();
    let round = |n: Pixels| f32::from(n).round() as i32;
    let state = Placement {
        width: round(normal.size.width),
        height: round(normal.size.height),
        x: Some(round(normal.origin.x)),
        y: Some(round(normal.origin.y)),
        maximized: matches!(bounds, WindowBounds::Maximized(_)),
    };
    if normal.size.width < px(MIN_WIDTH) || normal.size.height < px(MIN_HEIGHT) {
        return;
    }
    if let Err(e) = profile::save_window_state(&json!(state)) {
        log::warn!("Window bounds could not be saved. {e}");
    }
}

impl Desktop {
    pub fn observe_position(w: &mut Window, cx: &mut Context<Self>) {
        cx.observe_window_bounds(w, |s, w, cx| {
            let bounds = w.window_bounds();
            s.tasks.insert(
                "save-bounds",
                cx.background_executor().spawn({
                    let timer = cx.background_executor().timer(SAVE_DELAY);
                    async move {
                        timer.await;
                        save(bounds)
                    }
                }),
            );
        })
        .detach();
    }
    pub fn persist_position(&mut self, w: &Window) {
        if !self.demo {
            self.tasks.remove("save-bounds");
            save(w.window_bounds());
        }
    }
}

#[cfg(test)]
#[gpui::test]
fn removed_display_and_minimum_size(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| {
        let mut state: Placement = serde_json::from_value(
            json!({"width":1280,"height":860,"x":-100000,"y":50,"maximized":true}),
        )
        .unwrap();
        let (bounds, display) = state.restore(cx).unwrap();
        assert!(display.is_none());
        assert!(matches!(bounds, WindowBounds::Maximized(_)));
        assert_ne!(bounds.get_bounds().origin.x, px(-100000.));
        state = serde_json::from_value(json!({"width":759,"height":860})).unwrap();
        assert!(state.restore(cx).is_none());
        let state: Placement =
            serde_json::from_value(json!({"width":1024,"height":760,"x":40,"y":50})).unwrap();
        let (bounds, display) = state.restore(cx).unwrap();
        assert_eq!(display, Some(cx.primary_display().unwrap().id()));
        assert_eq!(bounds.get_bounds().origin, point(px(40.), px(50.)));
    })
}
