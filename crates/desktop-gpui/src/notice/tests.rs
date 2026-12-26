use super::*;

#[cfg(windows)]
#[test]
#[ignore = "opens real Windows popups and requires a desktop and GPU"]
fn windows_popup_does_not_activate() {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::{cell::RefCell, rc::Rc};
    use windows::Win32::{
        Foundation::{HWND, RECT},
        UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect, IsWindowVisible},
    };
    let result = Rc::new(RefCell::new(Vec::new()));
    let observed = result.clone();
    gpui_platform::application()
        .with_assets(assets::Assets)
        .run(move |cx| {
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
                for style in ["tray", "console", "drip"] {
                    let overlay = main
                        .update(cx, |s, _, cx| {
                            s.data["settings"]["notifications"]["style"] = json!(style);
                            s.deliver(vec![Event::JobCompleted("Test job".into())], cx);
                            s.notices.clone()
                        })
                        .unwrap();
                    // Let the native message loop deliver placement and paint events.
                    cx.background_executor()
                        .timer(Duration::from_millis(300))
                        .await;
                    let popup = overlay.update(cx, |s, _| s.window);
                    if let Some((popup, expected)) = popup {
                        let ok = popup
                            .update(cx, |_, w, _| {
                                let handle = HasWindowHandle::window_handle(w).unwrap();
                                let RawWindowHandle::Win32(raw) = handle.as_raw() else {
                                    return false;
                                };
                                let hwnd = HWND(raw.hwnd.get() as *mut _);
                                let mut rect = RECT::default();
                                let scaled = |n: gpui::Pixels| {
                                    (f32::from(n) * w.scale_factor()).round() as i32
                                };
                                // Query only this live window on its UI thread.
                                unsafe {
                                    let read = GetWindowRect(hwnd, &mut rect).is_ok();
                                    eprintln!(
                                        "{style}: {rect:?} client {:?} expected {expected:?}",
                                        w.bounds()
                                    );
                                    read && IsWindowVisible(hwnd).as_bool()
                                        && scaled(w.bounds().size.width)
                                            == scaled(expected.size.width)
                                        && scaled(w.bounds().size.height)
                                            == scaled(expected.size.height)
                                        && GetForegroundWindow() != hwnd
                                        && rect.left == scaled(expected.left())
                                        && rect.top == scaled(expected.top())
                                        && rect.right - rect.left == scaled(expected.size.width)
                                        && rect.bottom - rect.top == scaled(expected.size.height)
                                }
                            })
                            .unwrap_or(false);
                        if ok {
                            observed.borrow_mut().push(style);
                        }
                    }
                }
                cx.update(|cx| cx.quit());
            })
            .detach();
        });
    assert_eq!(*result.borrow(), ["tray", "console", "drip"]);
}

#[gpui::test]
fn system_delivery_respects_daemon_opt_out_and_distinct_tags(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| register(cx));
    let (desktop, cx) = cx.add_window_view(Desktop::fixture);
    desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["delivery"] = json!("system");
        s.deliver(
            vec![
                Event::DaemonExited,
                Event::JobCompleted("Backup".into()),
                Event::MountFailed("Archive".into()),
            ],
            cx,
        );
        assert!(s.notices.read(cx).items.is_empty());
        s.data["settings"]["notifications"]["daemonErrors"] = json!(true);
        s.deliver(vec![Event::DaemonExited], cx);
    });
    let delivered = cx.update(|_, cx| cx.windows().len());
    assert_eq!(delivered, 1);
    let notifications = cx.delivered_system_notifications();
    assert_eq!(notifications.len(), 3);
    assert!(
        notifications
            .iter()
            .any(|n| n.title == "Job completed" && n.body == "Backup")
    );
    assert!(
        notifications
            .iter()
            .any(|n| n.title == "Mount failed" && n.body == "Archive")
    );
    assert!(
        notifications
            .iter()
            .any(|n| n.title == "rclone stopped unexpectedly")
    );
}

#[gpui::test]
fn overlay_lifetime_and_style_changes(cx: &mut gpui::TestAppContext) {
    if !supported() {
        return;
    }
    let (desktop, cx) = cx.add_window_view(Desktop::fixture);
    let notices = desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["maxKept"] = json!(2);
        s.deliver(
            vec![
                Event::JobCompleted("old".into()),
                Event::JobFailed("sticky".into()),
                Event::MountReady("timed".into()),
            ],
            cx,
        );
        s.notices.clone()
    });
    cx.run_until_parked();
    let tray = notices.update(cx, |s, cx| {
        assert_eq!(s.items.len(), 2);
        assert_eq!(s.items[0].body, "sticky");
        assert_eq!(s.items[1].body, "timed");
        assert_eq!(cx.windows().len(), 2);
        assert_eq!(s.window.unwrap().1.size.width, px(320.));
        s.window.unwrap().0
    });
    let mut window = gpui::VisualTestContext::from_window(tray, cx);
    window.update(|w, cx| w.draw(cx).clear(cx));
    window.simulate_mouse_move(gpui::point(px(12.), px(12.)), None, Default::default());
    cx.background_executor
        .advance_clock(Duration::from_secs(10));
    notices.update(cx, |s, cx| {
        s.advance(cx.background_executor().now());
        assert_eq!(s.items.len(), 2);
        assert!(s.paused);
        s.config["style"] = json!("console");
        s.refresh(cx);
    });
    cx.run_until_parked();
    let console = notices.update(cx, |s, _| {
        assert_eq!(s.window.unwrap().1.size.width, px(400.));
        s.window.unwrap().0
    });
    let mut window = gpui::VisualTestContext::from_window(console, cx);
    window.update(|w, cx| w.draw(cx).clear(cx));
    window.simulate_mouse_move(gpui::point(px(12.), px(12.)), None, Default::default());
    window.simulate_mouse_move(gpui::point(px(-5.), px(-5.)), None, Default::default());
    cx.run_until_parked();
    notices.update(cx, |s, _| assert!(!s.paused && s.timer.is_some()));
    cx.background_executor.advance_clock(Duration::from_secs(7));
    cx.run_until_parked();
    notices.update(cx, |s, cx| {
        assert_eq!(s.items.len(), 1);
        assert_eq!(s.items[0].body, "sticky");
        s.config["style"] = json!("drip");
        s.refresh(cx);
    });
    cx.run_until_parked();
    notices.update(cx, |s, _| {
        assert_eq!(s.window.unwrap().1.size.width, px(200.))
    });
    desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["delivery"] = json!("system");
        s.deliver(vec![], cx);
    });
    cx.run_until_parked();
    notices.update(cx, |s, cx| {
        assert_eq!(cx.windows().len(), 1);
        assert!(s.window.is_none() && s.timer.is_none() && s.items.is_empty());
    });
}
