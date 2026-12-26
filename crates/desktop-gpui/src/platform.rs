use super::*;
use std::fs::{self, File};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::Tray;
#[cfg(not(target_os = "linux"))]
mod native;
#[cfg(not(target_os = "linux"))]
pub use native::Tray;

fn tray_image() -> Option<image::RgbaImage> {
    const WIDTH: u32 = 18;
    let image = image::load_from_memory(include_bytes!("../../../resources/icon.png")).ok()?;
    Some(
        image
            .resize(WIDTH, WIDTH, image::imageops::FilterType::Lanczos3)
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
}
impl Instance {
    pub fn acquire() -> Result<Option<Self>, String> {
        let dir = profile::dir()?;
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
            })),
            Err(std::fs::TryLockError::WouldBlock) => {
                fs::write(request, []).map_err(|e| e.to_string())?;
                Ok(None)
            }
            Err(e) => Err(e.to_string()),
        }
    }
}
#[cfg(windows)]
fn show(w: &Window, visible: bool) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{IsIconic, SW_HIDE, SW_RESTORE, SW_SHOW, ShowWindow},
    };
    if let Ok(handle) = HasWindowHandle::window_handle(w)
        && let RawWindowHandle::Win32(raw) = handle.as_raw()
    {
        let hwnd = HWND(raw.hwnd.get() as *mut _);
        // The native handle is borrowed for this call on the window's thread.
        unsafe {
            let _ = ShowWindow(
                hwnd,
                if !visible {
                    SW_HIDE
                } else if IsIconic(hwnd).as_bool() {
                    SW_RESTORE
                } else {
                    SW_SHOW
                },
            );
        }
    }
}
pub fn hide(_w: &Window, _cx: &App) {
    #[cfg(windows)]
    show(_w, false);
    #[cfg(target_os = "macos")]
    _cx.hide();
    #[cfg(target_os = "linux")]
    _w.minimize_window();
}

pub(crate) fn activate(w: &Window, cx: &App) {
    #[cfg(windows)]
    show(w, true);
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
    let mut initializing = start_minimized;
    if start_minimized {
        let _ = handle.update(cx, |s, w, cx| {
            if s.tray.is_none() {
                #[cfg(windows)]
                show(w, true);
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
        let action = if instance.request.exists() && fs::remove_file(&instance.request).is_ok() {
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
