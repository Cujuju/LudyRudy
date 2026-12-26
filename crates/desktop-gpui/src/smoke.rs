//! Exercise the packaged GPUI window with the disposable demo engine.
use super::*;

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
        return capture(handle, cx, std::path::Path::new(&dir)).await;
    }
    for page in PAGES {
        handle
            .update(cx, |app, _, cx| app.navigate(page, cx))
            .map_err(|e| e.to_string())?;
        draw_page(handle, page, cx).await?;
        println!("Rendered {page}");
    }
    Ok(())
}

#[cfg(feature = "captures")]
async fn capture(
    handle: gpui::WindowHandle<Desktop>,
    cx: &mut gpui::AsyncApp,
    dir: &std::path::Path,
) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for theme in ["dark", "light"] {
        let id = if theme == "dark" { "tonal" } else { theme };
        handle
            .update(cx, |app, _, cx| {
                app.invoke("updateGeneral", json!([{"theme":id}]), cx)
            })
            .map_err(|e| e.to_string())?;
        let start = std::time::Instant::now();
        let window: gpui::AnyWindowHandle = handle.into();
        loop {
            // Hidden windows don't automatically paint the newly selected theme.
            window
                .update(cx, |_, w, cx| w.draw(cx).clear(cx))
                .map_err(|e| e.to_string())?;
            if handle
                .update(cx, |app, _, _| {
                    !app.pending.contains("updateGeneral") && app.theme.id == id
                })
                .map_err(|e| e.to_string())?
            {
                break;
            }
            if start.elapsed() > STARTUP_LIMIT {
                return Err(format!("Failed to select {id}"));
            }
            cx.background_executor().timer(FRAME_WAIT).await;
        }
        for page in PAGES {
            handle
                .update(cx, |app, window, cx| {
                    // The Electron reference expands Appearance to fit every preview row.
                    if matches!(page, "Dashboard" | "Settings") {
                        window.resize(gpui::size(
                            px(1280.),
                            px(if page == "Settings" { 987. } else { 860. }),
                        ));
                    }
                    app.section = "Appearance";
                    app.navigate(page, cx);
                })
                .map_err(|e| e.to_string())?;
            // The first Browser draw starts the listing. Only a populated draw queues its SVGs.
            draw_page(handle, page, cx).await?;
            const ASSET_SETTLE: Duration = Duration::from_secs(2);
            cx.background_executor().timer(ASSET_SETTLE).await;
            let name = if page == "Settings" {
                "appearance".to_string()
            } else {
                page.to_lowercase()
            };
            let image = window
                .update(cx, |_, w, cx| {
                    w.draw(cx).clear(cx);
                    w.render_to_image()
                })
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            let filename = format!("{name}-{theme}.png");
            image.save(dir.join(&filename)).map_err(|e| e.to_string())?;
            let reference = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../docs/images")
                .join(&filename);
            if reference.is_file() {
                let expected = image::open(reference)
                    .map_err(|e| e.to_string())?
                    .to_rgba8();
                if image.dimensions() != expected.dimensions() {
                    return Err(format!(
                        "{filename} has dimensions {:?}, expected {:?}",
                        image.dimensions(),
                        expected.dimensions()
                    ));
                }
                let changed = expected
                    .pixels()
                    .zip(image.pixels())
                    .filter(|(a, b)| a != b)
                    .count();
                println!(
                    "{filename}: {changed} of {} pixels differ",
                    image.width() * image.height()
                );
            }
        }
    }
    Ok(())
}
