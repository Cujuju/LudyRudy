//! Exercise the packaged GPUI window with the disposable demo engine.
use super::*;
#[cfg(feature = "captures")]
mod captures;

const STARTUP_LIMIT: Duration = Duration::from_secs(30);
const FRAME_WAIT: Duration = Duration::from_millis(100);

async fn draw_page(
    handle: gpui::WindowHandle<Desktop>,
    page: &str,
    cx: &mut gpui::AsyncApp,
) -> Result<(), String> {
    let started = std::time::Instant::now();
    let window: gpui::AnyWindowHandle = handle.into();
    loop {
        window
            .update(cx, |_, w, cx| w.draw(cx).clear(cx))
            .map_err(|e| e.to_string())?;
        let ready =
            handle
                .update(cx, |app, _, _| {
                    if let Some(error) = &app.error {
                        return Err(error.clone());
                    }
                    Ok(app.page == page
                        && app.width > 0.
                        && (page != "Browser" || app.browser_ready()))
                })
                .map_err(|e| e.to_string())??;
        if ready {
            return Ok(());
        }
        if started.elapsed() > STARTUP_LIMIT {
            return Err(format!("Failed to render {page}"));
        }
        cx.background_executor().timer(FRAME_WAIT).await;
    }
}

pub async fn run(
    handle: gpui::WindowHandle<Desktop>,
    cx: &mut gpui::AsyncApp,
) -> Result<(), String> {
    let started = std::time::Instant::now();
    loop {
        let ready = handle
            .update(cx, |app, _, _| {
                if let Some(error) = &app.error {
                    return Err(error.clone());
                }
                Ok(app.data["daemon"]["sessionId"] == "demo"
                    && !list(&app.data["remotes"]).is_empty())
            })
            .map_err(|e| e.to_string())??;
        if ready {
            break;
        }
        if started.elapsed() > STARTUP_LIMIT {
            return Err("The demo inventory never loaded.".into());
        }
        cx.background_executor().timer(FRAME_WAIT).await;
    }
    #[cfg(feature = "captures")]
    if let Some(dir) = std::env::var_os("LUDYRUDY_CAPTURES") {
        return captures::run(handle, cx, std::path::Path::new(&dir)).await;
    }
    for page in PAGES {
        handle
            .update(cx, |app, _, cx| app.navigate(page, cx))
            .map_err(|e| e.to_string())?;
        draw_page(handle, page, cx).await?;
        println!("Rendered {page}");
    }
    #[cfg(target_os = "macos")]
    {
        notice::smoke::run(handle, cx).await?;
        println!("Checked notices");
    }
    Ok(())
}
