//! Save each surface as a PNG and count the pixels that differ from its Electron capture.
//! `LUDYRUDY_REFERENCE_IMAGES` overrides the README images for displays with a different scale.
//! `LUDYRUDY_SURFACES` names a folder of extra Electron captures and adds the other surfaces and themes.
use super::*;
use std::path::Path;

fn capture(w: &Window) -> gpui::Result<image::RgbaImage> {
    let image = w.render_to_image()?;
    let size = image.size();
    let mut bytes = image.into_bytes();
    for [blue, _, red, _] in bytes.as_chunks_mut().0 {
        std::mem::swap(blue, red);
    }
    image::RgbaImage::from_raw(size.width.0.try_into()?, size.height.0.try_into()?, bytes)
        .ok_or_else(|| std::io::Error::other("Invalid GPUI capture size").into())
}

const WIDTH: f32 = 1280.;
const HEIGHT: f32 = 860.;
// The Electron reference expands Appearance to fit every preview row.
const APPEARANCE_HEIGHT: f32 = 987.;
const ASSET_SETTLE: Duration = Duration::from_secs(2);
// The page SVGs are already cached when the later surfaces open.
const SURFACE_SETTLE: Duration = Duration::from_millis(500);

type Open = fn(&mut Desktop, &mut Context<Desktop>);
const README: [(&str, &str); 5] = [
    ("dashboard", "Dashboard"),
    ("storage", "Storage"),
    ("browser", "Browser"),
    ("transfers", "Transfers"),
    ("appearance", "Settings"),
];
const SURFACES: [(&str, &str, Open); 15] = [
    ("logs", "Logs", |_, _| ()),
    ("general", "Settings", |s, _| s.section = "General"),
    ("daemon", "Settings", |s, _| s.section = "Daemon & Security"),
    ("notifications", "Settings", |s, _| {
        s.section = "Notifications"
    }),
    ("updates", "Settings", |s, _| s.section = "Updates"),
    ("about", "Settings", |s, _| s.section = "About"),
    ("remote-drawer", "Storage", |s, cx| {
        s.open_remote(Value::Null, cx)
    }),
    ("vault-drawer", "Storage", |s, _| {
        s.open_vault("gdrive", &Value::Null)
    }),
    ("mount-drawer", "Dashboard", |s, cx| {
        s.open_mount("", Value::Null, cx)
    }),
    ("job-drawer", "Transfers", |s, _| s.open_job(Value::Null)),
    ("catalog-drawer", "Storage", |s, cx| {
        s.open_remote(Value::Null, cx);
        s.view["catalog"] = json!(true)
    }),
    ("picker-drawer", "Storage", |s, cx| {
        s.open_vault("gdrive", &Value::Null);
        s.view["record"]["picker"] = json!({"key":"targetPath","remote":"gdrive"});
        s.invoke("remoteFeatures", json!(["gdrive"]), cx);
        s.picker_load("", cx)
    }),
    ("crypt-drawer", "Storage", |s, cx| {
        open_provider(s, "crypt", cx)
    }),
    ("drive-drawer", "Storage", |s, cx| {
        open_provider(s, "drive", cx)
    }),
    ("picker-error-drawer", "Storage", |s, cx| {
        s.open_vault("gdrive", &Value::Null);
        s.view["record"]["picker"] = json!({"key":"targetPath","remote":"gdrive"});
        s.invoke("remoteFeatures", json!(["gdrive"]), cx);
        s.picker_load("Photos/missing", cx)
    }),
];
/// Add remote, on one provider's form.
fn open_provider(s: &mut Desktop, kind: &'static str, cx: &mut Context<Desktop>) {
    s.open_remote(Value::Null, cx);
    cx.spawn(async move |this, cx| {
        loop {
            let loaded = this.update(cx, |s, cx| {
                let loaded = !s.answer("remoteEditor").is_null();
                if loaded {
                    s.select_provider(kind);
                    cx.notify();
                }
                loaded
            });
            if loaded.unwrap_or(true) {
                return;
            }
            cx.background_executor().timer(FRAME_WAIT).await;
        }
    })
    .detach();
}
const THEMED: [(&str, &str); 4] = [
    ("dashboard", "Dashboard"),
    ("storage", "Storage"),
    ("transfers", "Transfers"),
    ("logs", "Logs"),
];

struct Session<'a> {
    handle: gpui::WindowHandle<Desktop>,
    cx: &'a mut gpui::AsyncApp,
    dir: &'a Path,
}

impl Session<'_> {
    async fn theme(&mut self, id: &'static str) -> Result<(), String> {
        let window: gpui::AnyWindowHandle = self.handle.into();
        self.handle
            .update(self.cx, |app, _, cx| {
                app.invoke("updateGeneral", json!([{"theme":id}]), cx)
            })
            .map_err(|e| e.to_string())?;
        let start = std::time::Instant::now();
        loop {
            // Hidden windows don't automatically paint the newly selected theme.
            window
                .update(self.cx, |_, w, cx| w.draw(cx).clear(cx))
                .map_err(|e| e.to_string())?;
            let ready = self
                .handle
                .update(self.cx, |app, _, _| {
                    !app.pending.contains("updateGeneral") && app.theme.id == id
                })
                .map_err(|e| e.to_string())?;
            if ready {
                return Ok(());
            }
            if start.elapsed() > STARTUP_LIMIT {
                return Err(format!("Failed to select {id}"));
            }
            self.cx.background_executor().timer(FRAME_WAIT).await;
        }
    }

    /// Remove every mount and mount profile, which brings back the setup guide.
    async fn clear_mounts(&mut self) -> Result<(), String> {
        let work = self
            .handle
            .update(self.cx, |app, _, cx| {
                let engine = app.engine.clone();
                let profiles = app.data["settings"]["mounts"].clone();
                tokio_bridge::spawn(cx, async move {
                    let mut engine = engine.lock().await;
                    engine.invoke("unmountAll", json!([])).await?;
                    for profile in list(&profiles) {
                        engine
                            .invoke("deleteMountProfile", json!([profile["id"]]))
                            .await?;
                    }
                    Ok::<_, String>(())
                })
            })
            .map_err(|e| e.to_string())?;
        work.await.map_err(|e| e.to_string())?
    }

    /// Save two stacked test notices in `style`, on a transparent background.
    async fn notices(&mut self, style: &'static str) -> Result<(), String> {
        let patch = json!([{"style":style,"delivery":"overlay","durationMs":60_000}]);
        self.handle
            .update(self.cx, |app, _, cx| {
                app.invoke("updateNotifications", patch, cx)
            })
            .map_err(|e| e.to_string())?;
        self.cx.background_executor().timer(SURFACE_SETTLE).await;
        for _ in 0..2 {
            self.handle
                .update(self.cx, |app, _, cx| app.preview_notice(cx))
                .map_err(|e| e.to_string())?;
            self.cx.background_executor().timer(SURFACE_SETTLE).await;
        }
        let window = self
            .handle
            .update(self.cx, |app, _, cx| app.notice_window(cx))
            .map_err(|e| e.to_string())?
            .ok_or("The notice window did not open")?;
        window
            .update(self.cx, |_, w, cx| {
                w.draw(cx).clear(cx);
                capture(w)
            })
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?
            .save(self.dir.join(format!("notices-{style}.png")))
            .map_err(|e| e.to_string())
    }

    async fn shot(
        &mut self,
        filename: &str,
        page: &'static str,
        height: f32,
        settle: Duration,
        reference: &Path,
        open: Open,
    ) -> Result<(), String> {
        let closing_panel = self
            .handle
            .update(self.cx, |app, window, cx| {
                let closing_panel = app.panel.is_some();
                window.resize(gpui::size(px(WIDTH), px(height)));
                app.section = "Appearance";
                app.navigate(page, cx);
                closing_panel
            })
            .map_err(|e| e.to_string())?;
        // Restore the opener before the next drawer captures its initial focus.
        if closing_panel {
            draw_page(self.handle, page, self.cx).await?;
        }
        self.handle
            .update(self.cx, |app, _, cx| {
                open(app, cx);
                cx.notify();
            })
            .map_err(|e| e.to_string())?;
        // The first Browser draw starts the listing. Only a populated draw queues its SVGs.
        draw_page(self.handle, page, self.cx).await?;
        self.cx.background_executor().timer(settle).await;
        let window: gpui::AnyWindowHandle = self.handle.into();
        let image = window
            .update(self.cx, |_, w, cx| {
                w.draw(cx).clear(cx);
                capture(w)
            })
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        image
            .save(self.dir.join(filename))
            .map_err(|e| e.to_string())?;
        let reference = reference.join(filename);
        if !reference.is_file() {
            return Ok(());
        }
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
        Ok(())
    }
}

pub(super) async fn run(
    handle: gpui::WindowHandle<Desktop>,
    cx: &mut gpui::AsyncApp,
    dir: &Path,
) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let surfaces = std::env::var_os("LUDYRUDY_SURFACES");
    let readme = std::env::var_os("LUDYRUDY_REFERENCE_IMAGES")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/images"));
    let mut session = Session { handle, cx, dir };
    for (scheme, id) in [("dark", "tonal"), ("light", "light")] {
        session.theme(id).await?;
        for (name, page) in README {
            let height = if page == "Settings" {
                APPEARANCE_HEIGHT
            } else {
                HEIGHT
            };
            let file = format!("{name}-{scheme}.png");
            session
                .shot(&file, page, height, ASSET_SETTLE, &readme, |_, _| ())
                .await?;
        }
        let Some(reference) = &surfaces else { continue };
        for (name, page, open) in SURFACES {
            let file = format!("{name}-{scheme}.png");
            let reference = Path::new(reference);
            session
                .shot(&file, page, HEIGHT, SURFACE_SETTLE, reference, open)
                .await?;
        }
    }
    let Some(reference) = &surfaces else {
        return Ok(());
    };
    for theme in Theme::all() {
        if matches!(theme.id, "tonal" | "light") {
            continue;
        }
        session.theme(theme.id).await?;
        // The Midnight theme's id would collide with the dark scheme's captures.
        let name = if theme.id == "dark" {
            "midnight"
        } else {
            theme.id
        };
        for (page_name, page) in THEMED {
            let file = format!("{page_name}-{name}.png");
            let reference = Path::new(reference);
            session
                .shot(&file, page, HEIGHT, SURFACE_SETTLE, reference, |_, _| ())
                .await?;
        }
    }
    session.theme("tonal").await?;
    for style in ["tray", "console"] {
        session.notices(style).await?;
    }
    session.clear_mounts().await?;
    for (scheme, id) in [("dark", "tonal"), ("light", "light")] {
        session.theme(id).await?;
        let file = format!("onboarding-{scheme}.png");
        let reference = Path::new(reference);
        session
            .shot(
                &file,
                "Dashboard",
                HEIGHT,
                SURFACE_SETTLE,
                reference,
                |_, _| (),
            )
            .await?;
    }
    Ok(())
}
