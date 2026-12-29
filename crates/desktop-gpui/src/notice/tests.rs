use super::*;

#[cfg(windows)]
#[test]
#[ignore = "opens real Windows popups and requires a desktop and GPU"]
fn windows_popup_does_not_activate() {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::{cell::RefCell, rc::Rc};
    use windows::Win32::{
        Foundation::{HWND, POINT, RECT},
        UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowRect, IsWindowVisible, WindowFromPoint,
        },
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
                    // A second notice resizes the open window.
                    main.update(cx, |s, _, cx| {
                        s.deliver(vec![Event::JobCompleted("Second job".into())], cx)
                    })
                    .unwrap();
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
                                        && scaled(w.viewport_size().width)
                                            == scaled(expected.size.width)
                                        && scaled(w.viewport_size().height)
                                            == scaled(expected.size.height)
                                        && GetForegroundWindow() != hwnd
                                        && {
                                            // The pointer is elsewhere, so a card lets clicks through too.
                                            let center = POINT {
                                                x: (rect.left + rect.right) / 2,
                                                y: (rect.top + rect.bottom) / 2,
                                            };
                                            pointer::set_click_through(w, false);
                                            let taken = WindowFromPoint(center) == hwnd;
                                            pointer::set_click_through(w, true);
                                            taken && WindowFromPoint(center) != hwnd
                                        }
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

#[cfg(any(windows, target_os = "macos"))]
#[gpui::test]
fn gaps_between_cards_let_clicks_through(cx: &mut gpui::TestAppContext) {
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let notices = desktop.update(cx, |s, cx| {
        s.deliver(
            vec![
                Event::JobFailed("one".into()),
                Event::JobFailed("two".into()),
            ],
            cx,
        );
        s.notices.clone()
    });
    cx.run_until_parked();
    let window = notices.update(cx, |s, _| s.window.unwrap().0);
    window.update(cx, |_, w, cx| w.draw(cx).clear(cx)).unwrap();
    notices.update(cx, |s, _| {
        let mut cards = s.targets.borrow().clone();
        cards.sort_by(|a, b| a.top().partial_cmp(&b.top()).unwrap());
        let [first, second] = cards[..] else {
            panic!("expected two cards, got {cards:?}")
        };
        assert_eq!(second.top() - first.bottom(), px(popup::GAP));
        assert_eq!(first.left(), px(popup::SHADOW_ROOM));
        let gap = gpui::point(first.center().x, first.bottom() + px(popup::GAP / 2.));
        assert!(pointer::over(first.center(), &cards));
        assert!(!pointer::over(gap, &cards));
    });
}

#[gpui::test]
fn system_delivery_respects_daemon_opt_out_and_distinct_tags(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| register(cx));
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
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
        assert!(s.notices.read(cx).queue.items().is_empty());
        s.data["settings"]["notifications"]["daemonErrors"] = json!(true);
        s.deliver(vec![Event::DaemonExited], cx);
    });
    let delivered = cx.update(|_, cx| cx.windows().len());
    assert_eq!(delivered, 1);
    let notifications = cx.platform().delivered_system_notifications();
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
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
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
        assert_eq!(s.live().count(), 2);
        assert_eq!(s.queue.items()[0].notice.input.body, "sticky");
        assert_eq!(s.queue.items()[1].notice.input.body, "timed");
        assert_eq!(cx.windows().len(), 2);
        assert_eq!(
            s.window.unwrap().1.size.width,
            px(320. + 2. * popup::SHADOW_ROOM)
        );
        s.window.unwrap().0
    });
    let mut window = gpui::VisualTestContext::from_window(tray, cx);
    window.update(|w, cx| w.draw(cx).clear(cx));
    window.simulate_mouse_move(gpui::point(px(12.), px(12.)), None, Default::default());
    cx.advance_clock(Duration::from_secs(10));
    notices.update(cx, |s, cx| {
        s.queue.advance(cx.background_executor().now());
        assert_eq!(s.live().count(), 2);
        assert!(s.queue.paused());
        let mut cfg = s.config.clone();
        cfg["style"] = json!("console");
        s.configure(&cfg, s.theme, cx);
        s.refresh(cx);
    });
    cx.run_until_parked();
    let console = notices.update(cx, |s, _| {
        assert_eq!(
            s.window.unwrap().1.size.width,
            px(popup::CONSOLE_WIDTH + 2. * popup::SHADOW_ROOM)
        );
        s.window.unwrap().0
    });
    let mut window = gpui::VisualTestContext::from_window(console, cx);
    window.simulate_accessibility_activation();
    window.update(|w, cx| {
        w.draw(cx).clear(cx);
        let tree = w.last_a11y_tree_update().unwrap();
        let labels: Vec<_> = tree
            .nodes
            .iter()
            .filter(|(_, n)| n.role() == Role::Button)
            .map(|(_, n)| n.label().expect("unnamed console action"))
            .collect();
        assert!(labels.contains(&"Clear all notifications"));
        assert!(labels.iter().any(|label| label.contains("sticky")));
    });
    window.simulate_mouse_move(gpui::point(px(12.), px(12.)), None, Default::default());
    window.simulate_mouse_move(gpui::point(px(-5.), px(-5.)), None, Default::default());
    cx.run_until_parked();
    notices.update(cx, |s, _| assert!(!s.queue.paused() && s.timer.is_some()));
    cx.advance_clock(Duration::from_secs(7));
    cx.run_until_parked();
    notices.update(cx, |s, cx| {
        assert_eq!(s.live().count(), 1);
        assert_eq!(s.queue.items()[0].notice.input.body, "sticky");
        let mut cfg = s.config.clone();
        cfg["style"] = json!("drip");
        s.configure(&cfg, s.theme, cx);
        s.refresh(cx);
    });
    cx.run_until_parked();
    notices.update(cx, |s, _| {
        // The latest notice expired. Older errors stay in history, not in the drip.
        assert!(s.window.is_none());
        assert_eq!(s.live().count(), 1);
    });
    desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["delivery"] = json!("system");
        s.deliver(vec![], cx);
    });
    cx.run_until_parked();
    notices.update(cx, |s, cx| {
        assert_eq!(cx.windows().len(), 1);
        assert!(s.window.is_none() && s.timer.is_none() && s.queue.items().is_empty());
    });
}

#[test]
fn tray_card_height_grows_for_long_text_and_newlines() {
    let short = popup::estimate_tray_card_height("Job completed", "Backup");
    let multi = popup::estimate_tray_card_height(
        "Mount failed",
        "Failed to mount remote archive because the local mount point directory is not empty and contains existing files that could not be merged.",
    );
    let newlines = popup::estimate_tray_card_height("Error", "line 1\nline 2\nline 3\nline 4");
    assert!(multi > short, "expected multi ({multi}) > short ({short})");
    assert!(
        newlines > short,
        "expected newlines ({newlines}) > short ({short})"
    );
}

#[test]
fn placement_respects_work_area_origins_and_clamps_tall_stacks() {
    use gpui::{Bounds, point, size};
    // Simulate a secondary/offset monitor with a top taskbar.
    let screen = Bounds::new(point(px(1920.), px(0.)), size(px(1280.), px(720.)));
    let area = Bounds::new(point(px(1920.), px(40.)), size(px(1280.), px(680.)));
    let (top, bounds) = popup::place(screen, area, "auto", 320., 140., popup::EDGE);
    assert!(top);
    assert_eq!(bounds.left(), px(1920. + 1280. - 320. - popup::EDGE));
    assert_eq!(bounds.top(), px(40. + popup::EDGE));

    // A very tall tray stack clamps within the work area while preserving top/bottom insets.
    let (_, clamped) = popup::place(screen, area, "bottom-right", 320., 2000., popup::EDGE);
    assert_eq!(clamped.size.height, px(680. - 2. * popup::EDGE));
    assert_eq!(clamped.top(), px(40. + popup::EDGE));
    assert_eq!(clamped.bottom(), px(720. - popup::EDGE));

    // Centered top drip sits flush with the work area top edge (inset = 0).
    let (drip_top, drip) = popup::place(screen, area, "top-center", 340., 52., 0.);
    assert!(drip_top);
    assert_eq!(drip.top(), px(40.));
    assert_eq!(drip.left(), px(1920. + (1280. - 340.) / 2.));
}

#[gpui::test]
fn tray_queue_evicts_oldest_and_animates_exit(cx: &mut gpui::TestAppContext) {
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let notices = desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["maxKept"] = json!(2);
        s.data["settings"]["notifications"]["durationMs"] = json!(1000);
        s.deliver(
            vec![
                Event::JobFailed("sticky-error".into()),
                Event::JobCompleted("timed-1".into()),
                Event::JobCompleted("timed-2".into()),
            ],
            cx,
        );
        s.notices.clone()
    });
    cx.run_until_parked();
    let short_height = notices.update(cx, |s, _| {
        // createNoticeQueue evicts the oldest notice past maxKept, sticky or not.
        assert_eq!(s.live().count(), 2);
        assert_eq!(s.queue.items()[0].notice.input.body, "timed-1");
        assert_eq!(s.queue.items()[1].notice.input.body, "timed-2");
        s.window.unwrap().1.size.height
    });

    // Pushing a long-body notice increases the popup height beyond the short stack.
    desktop.update(cx, |s, cx| {
        s.deliver(
            vec![Event::MountFailed(
                "Very long remote error description that wraps across several lines inside the 320px notification card to verify dynamic tray sizing and non-clipping layout.".into(),
            )],
            cx,
        );
    });
    cx.run_until_parked();
    notices.update(cx, |s, cx| {
        let tall_height = s.window.unwrap().1.size.height;
        assert!(
            tall_height > short_height,
            "expected tall_height ({tall_height:?}) > short_height ({short_height:?})"
        );
        // Dismissing a tray card moves it into exiting for 200ms.
        let id = s.queue.items()[0].notice.id;
        s.dismiss(id, cx);
        assert_eq!(s.live().count(), 1);
        assert_eq!(
            s.queue
                .items()
                .iter()
                .filter(|i| i.leaving.is_some())
                .count(),
            1
        );
        // The leaving card holds its place above the newer one.
        let (hidden, cards) = s.queue.tray_items();
        assert_eq!(hidden, 0);
        assert_eq!(cards[0].notice.id, id);
        assert!(cards[0].leaving.is_some() && cards[1].leaving.is_none());
    });
    cx.advance_clock(Duration::from_millis(250));
    cx.run_until_parked();
    notices.update(cx, |s, _| {
        assert!(s.queue.items().iter().all(|i| i.leaving.is_none()));
    });
}

#[gpui::test]
fn drip_only_opens_the_latest_notice(cx: &mut gpui::TestAppContext) {
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let notices = desktop.update(cx, |s, cx| {
        let cfg = &mut s.data["settings"]["notifications"];
        cfg["style"] = json!("drip");
        cfg["dripLip"] = json!(true);
        s.deliver(
            vec![
                Event::JobFailed("older".into()),
                Event::MountFailed("latest".into()),
            ],
            cx,
        );
        s.notices.clone()
    });
    cx.run_until_parked();
    notices.update(cx, |s, cx| s.hover(false, cx));
    cx.advance_clock(notices::SETTLE);
    cx.run_until_parked();
    let click = |cx: &mut gpui::VisualTestContext, width| {
        let (handle, bounds) = notices.update(cx, |s, _| s.window.unwrap());
        assert_eq!(bounds.size.width, px(width));
        let mut popup = gpui::VisualTestContext::from_window(handle, cx);
        popup.update(|w, cx| w.draw(cx).clear(cx));
        popup.simulate_click(gpui::point(px(10.), px(4.)), Default::default());
        cx.run_until_parked();
    };
    click(cx, 200.);
    notices.update(cx, |s, _| assert_eq!(s.live().count(), 2));
    click(cx, 340.);
    click(cx, 120.);
    notices.update(cx, |s, _| {
        assert!(s.queue.latest().is_none());
        assert_eq!(s.live().count(), 1);
        assert_eq!(s.queue.items()[0].notice.input.body, "older");
    });
}

#[gpui::test]
fn tray_dismissal_uses_current_motion_preference(cx: &mut gpui::TestAppContext) {
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let notices = desktop.update(cx, |s, cx| {
        s.deliver(vec![Event::JobCompleted("Backup".into())], cx);
        s.notices.clone()
    });
    cx.update(|_, cx| cx.set_reduce_motion(true));
    notices.update(cx, |s, cx| {
        s.dismiss(s.queue.items()[0].notice.id, cx);
        assert!(s.queue.items().is_empty());
    });
}
