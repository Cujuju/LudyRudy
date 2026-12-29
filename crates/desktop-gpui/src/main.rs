#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod assets;
mod browser;
mod clock;
mod controls;
mod dashboard;
mod dispatch;
mod frame;
mod logs;
mod notice;
mod onboarding;
mod platform;
mod settings;
mod smoke;
mod storage;
mod theme;
mod tokio_bridge;
mod transfers;
mod updates;
mod window_state;

use controls::*;
use gpui::{
    AnyElement, App, Bounds, Context, Div, FocusHandle, FontWeight, Hsla, Img, MouseButton, Role,
    SharedString, Stateful, Svg, Task, Window, WindowBounds, WindowOptions, div, img, prelude::*,
    px, relative, rgb, svg,
};
use ludyrudy_core::{engine::Engine, profile};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
    time::Duration,
};
use theme::Theme;
use tokio::sync::Mutex;

const PAGES: [&str; 6] = [
    "Dashboard",
    "Storage",
    "Browser",
    "Transfers",
    "Logs",
    "Settings",
];
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const VERSION: &str = env!("LUDYRUDY_VERSION");
/// Packaging sets the build version. Plain Cargo builds must not install updates.
const PACKAGED: bool = option_env!("LUDYRUDY_BUILD_VERSION").is_some();

struct Desktop {
    updates: updates::Updater,
    notices: gpui::Entity<notice::Overlay>,
    engine: Arc<Mutex<Engine>>,
    data: Value,
    page: &'static str,
    section: &'static str,
    theme: Theme,
    fields: HashMap<String, String>,
    panel: Option<&'static str>,
    view: Value,
    pending: HashSet<&'static str>,
    results: HashMap<&'static str, Value>,
    error: Option<String>,
    browser_state: browser::BrowserState,
    views: browser::Views,
    tasks: HashMap<&'static str, Task<()>>,
    focus: FocusHandle,
    drawer_focus: FocusHandle,
    drawer_end: FocusHandle,
    previous_focus: Option<FocusHandle>,
    modal_return: Option<FocusHandle>,
    editors: std::cell::RefCell<HashMap<String, FieldEditor>>,
    field_handles: std::cell::RefCell<HashMap<String, FocusHandle>>,
    active_field: Option<String>,
    speeds: VecDeque<(i64, f64)>,
    tray: Option<platform::Tray>,
    quitting: bool,
    demo: bool,
    paused: Option<Value>,
    cleared: Option<u64>,
    log_scroll: gpui::ScrollHandle,
    system_light: bool,
    width: f32,
    height: f32,
    scale: f32,
}

impl Desktop {
    fn with_state(
        engine: Arc<Mutex<Engine>>,
        data: Value,
        tray: Option<platform::Tray>,
        demo: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let main = window.window_handle();
        let notices = cx.new(|cx| notice::Overlay::new(main, cx));
        Self {
            updates: updates::Updater::default(),
            notices,
            engine,
            data,
            quitting: false,
            page: PAGES[0],
            section: "General",
            theme: Theme::resolve("system", false),
            fields: HashMap::new(),
            panel: None,
            view: json!({}),
            pending: HashSet::new(),
            results: HashMap::new(),
            error: None,
            browser_state: Default::default(),
            views: Default::default(),
            tasks: HashMap::new(),
            focus,
            drawer_focus: cx.focus_handle().tab_stop(false),
            drawer_end: cx.focus_handle().tab_stop(false),
            previous_focus: None,
            modal_return: None,
            editors: Default::default(),
            field_handles: Default::default(),
            active_field: None,
            speeds: VecDeque::new(),
            tray,
            demo,
            paused: None,
            cleared: None,
            log_scroll: Default::default(),
            system_light: false,
            width: 0.,
            height: 0.,
            scale: window.scale_factor(),
        }
    }

    #[cfg(test)]
    fn fixture(window: &mut Window, cx: &mut Context<Self>) -> Self {
        cujuju_ui::input::bind_input_keys(cx);
        let mut engine = Engine::new(true).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let state = runtime.block_on(async {
            engine.start().await.unwrap();
            engine.snapshot().await.unwrap()
        });
        Self::with_state(Arc::new(Mutex::new(engine)), state, None, true, window, cx)
    }

    fn new(
        engine: Arc<Mutex<Engine>>,
        settings: Value,
        demo: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut tray = platform::Tray::new(cx);
        let data = json!({"settings":settings,"daemon":{"state":"starting"}});
        if let Some(tray) = &mut tray {
            tray.sync(&data);
        }
        let mut app = Self::with_state(engine, data, tray, demo, window, cx);
        #[cfg(windows)]
        platform::observe_minimize(window, cx);
        if !demo {
            if let Ok(directory) = profile::dir() {
                app.restore_views(profile::ViewFile::new(directory));
                cx.on_app_quit(|s, _| {
                    s.flush_views();
                    std::future::ready(())
                })
                .detach();
            }
            Self::observe_position(window, cx);
        }
        let weak = cx.weak_entity();
        window.on_window_should_close(cx, move |w, cx| {
            weak.update(cx, |s, cx| s.close(w, cx)).ok();
            false
        });
        app.invoke("initialize", json!([]), cx);
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(POLL_INTERVAL).await;
                if this
                    .update(cx, |s, cx| {
                        s.tick_updates(cx);
                        if s.pending.is_empty() {
                            s.invoke("poll", json!([]), cx);
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        app
    }

    fn dismiss(&mut self) {
        self.panel = None;
        self.modal_return = None;
        self.fields.clear();
        self.editors
            .get_mut()
            .retain(|key, _| self.page == "Browser" && key == "filter");
        self.view["record"] = Value::Null;
        self.view["dropdown"] = Value::Null;
        for key in ["remoteEditor", "generateSecret", "startAuth"] {
            self.results.remove(key);
        }
    }

    fn navigate(&mut self, page: &'static str, cx: &mut Context<Self>) {
        self.dismiss();
        self.page = page;
        self.error = None;
        self.view["logsCopied"] = Value::Null;
        cx.notify();
    }

    fn close(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.flush_views();
        self.persist_position(w);
        if cfg!(target_os = "macos")
            || (self.tray.is_some() && self.data["settings"]["general"]["closeToTray"] == true)
        {
            platform::hide(w, cx);
        } else {
            self.shutdown(false, cx);
        }
    }

    fn shutdown(&mut self, restart: bool, cx: &mut Context<Self>) {
        let install = self.data["settings"]["updates"]["autoInstall"] == "restart";
        self.finish(restart, install, cx);
    }

    fn finish(&mut self, restart: bool, install: bool, cx: &mut Context<Self>) {
        if self.quitting {
            return;
        }
        self.quitting = true;
        self.flush_views();
        // GPUI gives quit observers only 200 ms. Let rclone finish unmounting before quitting.
        let engine = self.engine.clone();
        let staged = if install {
            self.updates.take_ready()
        } else {
            None
        };
        let applying = staged.is_some();
        let stop = tokio_bridge::spawn(cx, async move {
            let mut engine = engine.lock().await;
            if let Some(update) = staged {
                update.install(&mut engine, restart).await?;
            } else {
                engine.stop().await;
            }
            Ok::<_, String>(())
        });
        cx.spawn(async move |this, cx| {
            if let Err(error) = stop.await.map_err(|e| e.to_string()).and_then(|r| r) {
                let _ = this.update(cx, |s, cx| {
                    s.quitting = false;
                    if applying {
                        s.install_failed(&error, cx);
                        s.invoke("poll", json!([]), cx);
                    }
                    s.error = Some(error);
                    cx.notify();
                });
                platform::answer_quit(false);
                return;
            }
            cx.update(|cx| {
                if restart && !applying {
                    cx.set_restart_arguments(std::env::args_os().skip(1).collect());
                    cx.restart();
                } else {
                    cx.quit();
                }
            });
            platform::answer_quit(true);
        })
        .detach();
    }
}

fn main() -> std::process::ExitCode {
    if std::env::args_os().any(|arg| arg == "--version") {
        println!("LudyRudy {VERSION} (GPUI)");
        return std::process::ExitCode::SUCCESS;
    }
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            if std::env::args_os().any(|arg| arg == "--smoke") {
                eprintln!("{error}");
            } else {
                platform::startup_error(&error);
            }
            std::process::ExitCode::FAILURE
        }
    }
}

/// Quitting on macOS exits with success before `run` can return the error.
fn exit_failed_smoke(error: &str) {
    if cfg!(target_os = "macos") {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let smoke = std::env::args_os().any(|arg| arg == "--smoke");
    let demo = smoke || std::env::args_os().any(|arg| arg == "--demo");
    let result = std::rc::Rc::new(std::cell::RefCell::new(Err(
        "Native window did not finish startup.".to_string(),
    )));
    let outcome = result.clone();
    let _temporary = if demo {
        let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
        profile::init_dir(temp.path().to_owned())?;
        Some(temp)
    } else {
        None
    };
    let Some(instance) = platform::Instance::acquire()? else {
        return Ok(());
    };
    let engine = Engine::new(demo)?;
    let settings = engine.settings().clone();
    let start_minimized = settings["general"]["startMinimized"] == true
        || std::env::args_os().any(|arg| arg == "--login-minimized");
    let engine = Arc::new(Mutex::new(engine));
    instance
        .application()
        .with_assets(assets::Assets)
        .run(move |cx| {
            cujuju_ui::input::bind_input_keys(cx);
            notice::register(cx);
            if let Err(error) = tokio_bridge::init(cx) {
                let error = error.to_string();
                if smoke {
                    exit_failed_smoke(&error);
                }
                *outcome.borrow_mut() = Err(error);
                cx.quit();
                return;
            }
            let shutdown = engine.clone();
            cx.on_app_quit(move |cx| {
                let engine = shutdown.clone();
                let stop = tokio_bridge::spawn(cx, async move { engine.lock().await.stop().await });
                async move {
                    let _ = stop.await;
                }
            })
            .detach();
            let (bounds, display_id) = window_state::load(demo, cx);
            let options = WindowOptions {
                app_id: Some(platform::APP_ID.into()),
                display_id,
                show: !start_minimized || cfg!(target_os = "linux"),
                focus: !start_minimized,
                window_bounds: Some(bounds),
                window_min_size: Some(gpui::size(
                    px(window_state::MIN_WIDTH),
                    px(window_state::MIN_HEIGHT),
                )),
                titlebar: Some(gpui::TitlebarOptions {
                    title: Some("LudyRudy".into()),
                    appears_transparent: true,
                    traffic_light_position: Some(gpui::point(px(18.), px(9.))),
                }),
                ..Default::default()
            };
            let opening = cx.open_window(options, move |w, cx| {
                cx.new(|cx| Desktop::new(engine, settings, demo, w, cx))
            });
            cx.spawn(async move |cx| {
                let handle = match opening.await {
                    Ok(h) => h,
                    Err(e) => {
                        let error = format!("Could not open LudyRudy: {e}");
                        if smoke {
                            exit_failed_smoke(&error);
                        }
                        *outcome.borrow_mut() = Err(error);
                        cx.update(|cx| cx.quit());
                        return;
                    }
                };
                if smoke {
                    let checked = smoke::run(handle, cx).await;
                    if let Err(error) = &checked {
                        exit_failed_smoke(error);
                    }
                    *outcome.borrow_mut() = checked;
                    cx.update(|cx| cx.quit());
                } else {
                    *outcome.borrow_mut() = Ok(());
                    platform::listen(instance, handle, start_minimized, cx).await;
                }
            })
            .detach();
        });
    result.borrow().clone()
}

#[cfg(test)]
mod tests;
