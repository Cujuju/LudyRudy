use super::*;
use std::fs::{self, File};

pub use profile::login::APP_ID;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::Tray;
#[cfg(not(target_os = "linux"))]
mod native;
#[cfg(not(target_os = "linux"))]
pub use native::Tray;
#[cfg(windows)]
mod win;
#[cfg(windows)]
pub use win::observe_minimize;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(target_os = "macos")]
pub(crate) mod objc;
#[cfg(target_os = "macos")]
mod terminate;

/// The width of the tray icon before display scaling.
const TRAY_WIDTH: u32 = 18;

fn tray_image(width: u32) -> Option<image::RgbaImage> {
    let image = image::load_from_memory(include_bytes!("../../../resources/icon.png")).ok()?;
    Some(
        image
            .resize(width, width, image::imageops::FilterType::Lanczos3)
            .into_rgba8(),
    )
}

pub fn startup_error(message: &str) {
    let message = ludyrudy_core::log::redact(message);
    eprintln!("LudyRudy: {message}");
    #[cfg(windows)]
    {
        use windows::{
            Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW},
            core::{HSTRING, w},
        };
        // No GPUI window is available during initialization failures.
        unsafe {
            MessageBoxW(
                None,
                &HSTRING::from(&message),
                w!("LudyRudy"),
                MB_ICONERROR | MB_OK,
            );
        }
    }
}

pub struct Instance {
    _lock: File,
    request: std::path::PathBuf,
    #[cfg(target_os = "macos")]
    reopen: std::rc::Rc<std::cell::Cell<bool>>,
}
impl Instance {
    pub fn application(&self) -> gpui::Application {
        let app = gpui_platform::application();
        #[cfg(target_os = "macos")]
        {
            let request = self.reopen.clone();
            // A Dock reopen can precede completion of the initial asynchronous window open.
            app.on_reopen(move |_| request.set(true));
        }
        app
    }
    fn activation_requested(&self) -> bool {
        #[cfg(target_os = "macos")]
        if self.reopen.replace(false) {
            return true;
        }
        self.request.exists() && fs::remove_file(&self.request).is_ok()
    }
    pub fn acquire() -> Result<Option<Self>, String> {
        Self::in_profile(&profile::dir()?)
    }
    fn in_profile(dir: &std::path::Path) -> Result<Option<Self>, String> {
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("desktop.lock"))
            .map_err(|e| e.to_string())?;
        let request = dir.join("activate");
        match lock.try_lock() {
            Ok(()) => Ok(Some(Self {
                _lock: lock,
                request,
                #[cfg(target_os = "macos")]
                reopen: Default::default(),
            })),
            Err(std::fs::TryLockError::WouldBlock) => {
                fs::write(request, []).map_err(|e| e.to_string())?;
                Ok(None)
            }
            Err(e) => Err(e.to_string()),
        }
    }
}
/// Tell a waiting system quit how the shutdown ended. Call it without borrowing the app.
pub fn answer_quit(_quit: bool) {
    #[cfg(target_os = "macos")]
    terminate::settle(_quit);
}
pub fn hide(_w: &Window, _cx: &App) {
    #[cfg(windows)]
    win::show(_w, windows::Win32::UI::WindowsAndMessaging::SW_HIDE);
    #[cfg(target_os = "macos")]
    _cx.hide();
    #[cfg(target_os = "linux")]
    _w.minimize_window();
}

pub(crate) fn activate(w: &Window, cx: &App) {
    #[cfg(windows)]
    win::show(w, windows::Win32::UI::WindowsAndMessaging::SW_SHOW);
    cx.activate(true);
    w.activate_window();
}

fn items(data: &Value) -> Vec<(String, String, bool)> {
    let state = string(&data["daemon"]["state"]);
    let mut items = vec![
        ("open".into(), "Open LudyRudy".into(), true),
        ("status".into(), format!("rclone: {state}"), false),
        (
            "startDaemon".into(),
            "Start daemon".into(),
            state == "stopped",
        ),
        (
            "stopDaemon".into(),
            "Stop daemon".into(),
            matches!(state, "running" | "error"),
        ),
        (
            "restartDaemon".into(),
            "Restart daemon".into(),
            state != "starting",
        ),
    ];
    for p in list(&data["settings"]["mounts"]) {
        if !data["daemon"]["configId"].is_string() || p["configId"] != data["daemon"]["configId"] {
            continue;
        }
        let active = list(&data["mounts"])
            .iter()
            .find(|m| m["profileId"] == p["id"]);
        let (method, label, id) = if let Some(m) = active {
            ("unmount", "Unmount", &m["id"])
        } else {
            ("mountProfile", "Mount", &p["id"])
        };
        let session = &data["daemon"]["sessionId"];
        let action = json!([method, id, session, p["configId"]]).to_string();
        items.push((
            action,
            format!("{label} {}", string(&p["name"])),
            state == "running" && session.is_string(),
        ));
    }
    items.push(("restart".into(), "Restart LudyRudy".into(), true));
    items.push(("quit".into(), "Quit LudyRudy".into(), true));
    items
}

fn command(action: &str, data: &Value) -> Option<(&'static str, Value)> {
    if let Some(method) = ["startDaemon", "restartDaemon", "stopDaemon"]
        .into_iter()
        .find(|m| *m == action)
    {
        return Some((method, json!([])));
    }
    let args: Value = serde_json::from_str(action).ok()?;
    if !args[2].is_string()
        || args[2] != data["daemon"]["sessionId"]
        || args[3] != data["daemon"]["configId"]
    {
        return None;
    }
    let method = ["mountProfile", "unmount"]
        .into_iter()
        .find(|m| *m == args[0])?;
    Some((method, json!([args[1]])))
}

pub async fn listen(
    instance: Instance,
    handle: gpui::WindowHandle<Desktop>,
    start_minimized: bool,
    cx: &mut gpui::AsyncApp,
) {
    const EVENT_POLL: Duration = Duration::from_millis(150);
    #[cfg(target_os = "macos")]
    let system_quit = terminate::Guard::new();
    #[cfg(target_os = "macos")]
    cx.update(|cx| menu::install(handle, cx));
    let mut initializing = start_minimized;
    if start_minimized {
        let _ = handle.update(cx, |s, w, cx| {
            if s.tray.is_none() {
                #[cfg(windows)]
                win::show(
                    w,
                    windows::Win32::UI::WindowsAndMessaging::SW_SHOWMINNOACTIVE,
                );
                #[cfg(not(windows))]
                w.minimize_window();
            } else if cfg!(target_os = "linux") {
                hide(w, cx);
            }
        });
    }
    loop {
        cx.background_executor().timer(EVENT_POLL).await;
        if initializing {
            let Ok(waiting) = handle.update(cx, |s, w, cx| {
                if s.pending.contains("initialize") {
                    return true;
                }
                if s.error.is_some() || s.data["daemon"]["state"] == "error" {
                    activate(w, cx);
                }
                false
            }) else {
                break;
            };
            initializing = waiting;
        }
        #[cfg(target_os = "macos")]
        let quit = system_quit.requested();
        #[cfg(not(target_os = "macos"))]
        let quit = false;
        let action = if quit {
            Some("quit".into())
        } else if instance.activation_requested() {
            Some("open".into())
        } else {
            Tray::event()
        };
        let Some(action) = action else { continue };
        if handle
            .update(cx, |s, w, cx| match action.as_str() {
                "open" => activate(w, cx),
                "tray-failed" => {
                    s.tray = None;
                    activate(w, cx);
                }
                "quit" | "restart" => s.shutdown(action == "restart", cx),
                _ => {
                    if let Some((method, args)) = command(&action, &s.data) {
                        s.invoke(method, args, cx);
                    }
                }
            })
            .is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_launch_requests_activation_once_per_profile() {
        let profile = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let primary = Instance::in_profile(profile.path()).unwrap().unwrap();
        let independent = Instance::in_profile(other.path()).unwrap().unwrap();
        assert!(!primary.activation_requested());
        assert!(Instance::in_profile(profile.path()).unwrap().is_none());
        assert!(!independent.activation_requested());
        assert!(primary.activation_requested());
        assert!(!primary.activation_requested());
        drop(primary);
        assert!(Instance::in_profile(profile.path()).unwrap().is_some());
    }
    #[test]
    fn tray_excludes_unbound_profiles_and_rejects_replaced_sessions() {
        let mut state = json!({"daemon":{"state":"running","configId":"A","sessionId":"first"},
            "settings":{"mounts":[{"name":"Work","id":"a","configId":"A"},{"name":"Home","id":"b","configId":"B"}]}});
        let menu = items(&state);
        assert!(!menu.iter().any(|(_, label, _)| label.contains("Home")));
        let (id, _, _) = menu
            .iter()
            .find(|(_, label, _)| label == "Mount Work")
            .unwrap();
        assert_eq!(command(id, &state), Some(("mountProfile", json!(["a"]))));
        state["daemon"]["sessionId"] = json!("second");
        assert!(command(id, &state).is_none());
    }
}
