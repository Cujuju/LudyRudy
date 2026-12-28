//! X11 SHAPE changes input independently of the window's painted alpha.
use super::*;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::sync::LazyLock;
use x11rb::{
    protocol::{
        shape::{ConnectionExt, SK, SO},
        xproto::{ClipOrdering, Rectangle},
    },
    rust_connection::RustConnection,
};

pub(super) fn connection() -> Option<&'static RustConnection> {
    static X11: LazyLock<Option<RustConnection>> = LazyLock::new(|| {
        let (conn, _) = x11rb::connect(None).ok()?;
        let version = conn.shape_query_version().ok()?.reply().ok()?;
        // Input shapes were added in version 1.1.
        ((version.major_version, version.minor_version) >= (1, 1)).then_some(conn)
    });
    X11.as_ref()
}

pub(super) fn apply(window: &Window, rectangles: &[Rectangle]) {
    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::Xcb(raw) = handle.as_raw() else {
        return;
    };
    let Some(conn) = connection() else { return };
    let result = conn
        .shape_rectangles(
            SO::SET,
            SK::INPUT,
            ClipOrdering::UNSORTED,
            raw.window.get(),
            0,
            0,
            rectangles,
        )
        .map_err(x11rb::errors::ReplyError::from)
        .and_then(|cookie| cookie.check());
    if let Err(error) = result {
        log::error!("Could not set X11 notice input region: {error}");
    }
}

pub(super) fn input_region(
    targets: Targets,
    window: &mut Window,
    cx: &mut App,
) -> impl IntoElement + use<> {
    let previous = window.use_state(cx, |_, _| Vec::<Bounds<gpui::DevicePixels>>::new());
    // Paint runs after every card has recorded its final bounds during prepaint.
    gpui::canvas(
        |_, _, _| (),
        move |_, _, window, cx| {
            let bounds: Vec<_> = targets
                .borrow()
                .iter()
                .map(|b| b.to_device_pixels(window.scale_factor()))
                .collect();
            if previous.read(cx) == &bounds {
                return;
            }
            let rectangles: Vec<_> = bounds
                .iter()
                .map(|rect| Rectangle {
                    x: rect.origin.x.0 as i16,
                    y: rect.origin.y.0 as i16,
                    width: rect.size.width.0 as u16,
                    height: rect.size.height.0 as u16,
                })
                .collect();
            apply(window, &rectangles);
            previous.update(cx, |last, _| *last = bounds);
        },
    )
    .absolute()
    .inset_0()
}

#[test]
#[ignore = "opens a real popup on an X11 desktop with SHAPE 1.1"]
fn x11_notice_input_region() {
    use super::popup::{EDGE, GAP};
    use std::{cell::Cell, rc::Rc, time::Instant};

    let passed = Rc::new(Cell::new(false));
    let observed = passed.clone();
    gpui_platform::application()
        .with_assets(assets::Assets)
        .run(move |cx| {
            assert!(
                supported(cx),
                "run in an X11 session without WAYLAND_DISPLAY"
            );
            let open = cx.open_window(
                WindowOptions {
                    show: false,
                    focus: false,
                    ..Default::default()
                },
                |w, cx| cx.new(|cx| Desktop::fixture(w, cx)),
            );
            cx.spawn(async move |cx| {
                let main = open.await.unwrap();
                let overlay = main
                    .update(cx, |s, _, cx| {
                        s.data["settings"]["notifications"]["style"] = json!("tray");
                        s.deliver(
                            vec![
                                Event::JobFailed("one".into()),
                                Event::JobFailed("two".into()),
                            ],
                            cx,
                        );
                        s.notices.clone()
                    })
                    .unwrap();
                let start = Instant::now();
                while start.elapsed() < Duration::from_secs(10) {
                    cx.background_executor()
                        .timer(Duration::from_millis(50))
                        .await;
                    let Some((popup, _)) = overlay.update(cx, |s, _| s.window) else {
                        continue;
                    };
                    let ready = popup
                        .update(cx, |_, w, _| {
                            let handle = HasWindowHandle::window_handle(w).unwrap();
                            let RawWindowHandle::Xcb(raw) = handle.as_raw() else {
                                return false;
                            };
                            let reply = connection()
                                .unwrap()
                                .shape_get_rectangles(raw.window.get(), SK::INPUT)
                                .unwrap()
                                .reply()
                                .unwrap();
                            let [first, second] = reply.rectangles[..] else {
                                return false;
                            };
                            let scaled = |n: f32| (n * w.scale_factor()).round() as i32;
                            i32::from(first.x) == scaled(EDGE)
                                && first.x == second.x
                                && i32::from(first.y) == scaled(EDGE)
                                && i32::from(second.y)
                                    - i32::from(first.y)
                                    - i32::from(first.height)
                                    == scaled(GAP)
                        })
                        .unwrap_or(false);
                    if ready {
                        observed.set(true);
                        break;
                    }
                }
                cx.update(|cx| cx.quit());
            })
            .detach();
        });
    assert!(passed.get(), "expected two separate card input rectangles");
}
