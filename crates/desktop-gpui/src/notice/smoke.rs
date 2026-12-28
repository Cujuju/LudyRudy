//! Check the live notice windows on macOS. AppKit needs the main thread, which `cargo test` does not offer.
use super::*;

const SETTLE: Duration = Duration::from_millis(500);
type Main = gpui::WindowHandle<Desktop>;
struct Popup {
    window: gpui::AnyWindowHandle,
    bounds: Bounds<gpui::Pixels>,
    targets: Vec<Bounds<gpui::Pixels>>,
}

pub(crate) async fn run(main: Main, cx: &mut gpui::AsyncApp) -> Result<(), String> {
    for hidden in [false, true] {
        if hidden {
            cx.update(|cx| cx.hide());
            cx.background_executor().timer(SETTLE).await;
        }
        for style in ["tray", "console", "drip"] {
            check(main, style, hidden, cx)
                .await
                .map_err(|e| format!("{style} notices, app hidden: {hidden}: {e}"))?;
        }
    }
    // This moves and clicks the real pointer, so it is opt-in.
    if std::env::var("LUDYRUDY_SMOKE_POINTER").as_deref() == Ok("1") {
        follow_pointer(main, cx).await?;
    }
    Ok(())
}

async fn show(
    main: Main,
    style: &str,
    name: &str,
    cx: &mut gpui::AsyncApp,
) -> Result<Popup, String> {
    let patch =
        json!([{"style":style,"delivery":"overlay","position":"top-right","durationMs":60_000}]);
    main.update(cx, |s, _, cx| s.invoke("updateNotifications", patch, cx))
        .map_err(|e| e.to_string())?;
    cx.background_executor().timer(SETTLE).await;
    let overlay = main
        .update(cx, |s, _, cx| {
            s.deliver(vec![Event::JobCompleted(name.into())], cx);
            s.notices.clone()
        })
        .map_err(|e| e.to_string())?;
    cx.background_executor().timer(SETTLE).await;
    overlay
        .update(cx, |s, _| {
            s.window.map(|(window, bounds)| Popup {
                window,
                bounds,
                targets: s.targets.borrow().clone(),
            })
        })
        .ok_or_else(|| "no window opened".into())
}

async fn clear(main: Main, cx: &mut gpui::AsyncApp) -> Result<(), String> {
    main.update(cx, |s, _, cx| s.notices.update(cx, |s, cx| s.clear_all(cx)))
        .map_err(|e| e.to_string())?;
    cx.background_executor().timer(SETTLE).await;
    Ok(())
}

async fn check(
    main: Main,
    style: &str,
    hidden: bool,
    cx: &mut gpui::AsyncApp,
) -> Result<(), String> {
    let first = show(main, style, "First job", cx).await?;
    let popup = show(main, style, "Second job", cx).await?;
    if first.window != popup.window {
        return Err("the second notice reopened the window".into());
    }
    let on_screen = popup
        .window
        .update(cx, |_, w, _| {
            if w.bounds() != popup.bounds || w.viewport_size() != popup.bounds.size {
                return Err(format!("{:?} instead of {:?}", w.bounds(), popup.bounds));
            }
            if !pointer::shown_inactive(w) {
                return Err("the window is not up, or took the keyboard".into());
            }
            if pointer::app_hidden() != hidden {
                return Err("the notice changed whether the app is hidden".into());
            }
            let clickable = if style == "tray" { 2 } else { 1 };
            if popup.targets.len() != clickable {
                return Err(format!("clickable areas: {:?}", popup.targets));
            }
            Ok(pointer::on_screen(w))
        })
        .map_err(|e| e.to_string())??;
    if !on_screen {
        println!("Skipped {style} hit tests: the screen is locked or asleep");
        return clear(main, cx).await;
    }
    for through in [false, true] {
        popup
            .window
            .update(cx, |_, w, _| pointer::set_click_through(w, through))
            .map_err(|e| e.to_string())?;
        // The window server applies the change once the event loop turns.
        cx.background_executor().timer(SETTLE).await;
        let follows = popup
            .window
            .update(cx, |_, w, _| {
                (popup.targets.iter()).all(|card| pointer::takes_click(w, card.center()) != through)
            })
            .map_err(|e| e.to_string())?;
        if !follows {
            return Err(format!("clicks ignore click-through = {through}"));
        }
    }
    println!("Hit tested {style}, app hidden: {hidden}");
    clear(main, cx).await
}

/// The real pointer over a gap leaves clicks to the window below. Over a card, a click opens it.
async fn follow_pointer(main: Main, cx: &mut gpui::AsyncApp) -> Result<(), String> {
    show(main, "tray", "First job", cx).await?;
    let popup = show(main, "tray", "Second job", cx).await?;
    let mut cards = popup.targets.clone();
    cards.sort_by(|a, b| f32::from(a.top()).total_cmp(&f32::from(b.top())));
    let [first, second] = cards[..] else {
        return Err(format!("expected two cards, got {cards:?}"));
    };
    let gap = gpui::point(
        first.center().x,
        first.bottom() + (second.top() - first.bottom()) / 2.,
    );
    for (name, at, taken) in [("card", first.center(), true), ("gap", gap, false)] {
        pointer::warp(popup.bounds.origin + at);
        cx.background_executor().timer(SETTLE).await;
        let paused = main
            .update(cx, |s, _, cx| s.notices.read(cx).queue.paused())
            .map_err(|e| e.to_string())?;
        if paused != taken {
            return Err(format!(
                "the pointer on the {name} pauses the timers: {paused}"
            ));
        }
        let takes = popup
            .window
            .update(cx, |_, w, _| pointer::takes_click(w, at))
            .map_err(|e| e.to_string())?;
        if takes != taken {
            return Err(format!("a click on the {name} reaches the popup: {takes}"));
        }
    }
    let live = |cx: &mut gpui::AsyncApp| {
        main.update(cx, |s, _, cx| s.notices.read(cx).live().count())
            .map_err(|e| e.to_string())
    };
    pointer::warp(popup.bounds.origin + first.center());
    cx.background_executor().timer(SETTLE).await;
    pointer::click(popup.bounds.origin + first.center());
    cx.background_executor().timer(SETTLE).await;
    if live(cx)? != 1 {
        return Err("a click on a card did not open it".into());
    }
    println!("Followed the pointer over a gap and clicked a card");
    clear(main, cx).await
}
