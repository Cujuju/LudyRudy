//! Apply a user's explicit launch preference for this executable only.
use serde_json::Value;

#[cfg(target_os = "macos")]
mod macos;

pub const APP_ID: &str = if cfg!(debug_assertions) {
    "com.cujuju.ludyrudy.dev"
} else {
    "com.cujuju.ludyrudy"
};

pub fn supported() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        if super::argument("--user-data-dir").is_some() || super::argument("--demo").is_some() {
            return false;
        }
        #[cfg(target_os = "macos")]
        {
            std::env::current_exe().is_ok_and(|exe| bundled_app(&exe) && macos::available())
        }
        #[cfg(not(target_os = "macos"))]
        cfg!(windows)
    })
}

pub(crate) fn apply(general: &Value, explicit: bool) -> Result<(), String> {
    #[cfg(windows)]
    if supported() {
        return windows_login(general, explicit);
    }
    #[cfg(target_os = "macos")]
    if supported() {
        // macOS starts the bundle without arguments. It reads startMinimized from the profile.
        return if explicit {
            macos::apply(general["launchAtLogin"] == true)
        } else {
            Ok(())
        };
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = (general, explicit);
    Err("Launch at login is unavailable for this profile.".into())
}

#[cfg(any(test, target_os = "macos"))]
fn bundled_app(exe: &std::path::Path) -> bool {
    let Some(contents) = exe.parent().and_then(std::path::Path::parent) else {
        return false;
    };
    contents
        .parent()
        .is_some_and(|dir| dir.extension().is_some_and(|ext| ext == "app"))
        && contents.ends_with("Contents")
        && exe.parent().is_some_and(|dir| dir.ends_with("MacOS"))
        && contents.join("Info.plist").is_file()
}

#[test]
fn macos_requires_an_application_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let contents = dir.path().join("LudyRudy.app/Contents");
    std::fs::create_dir_all(&contents).unwrap();
    let app = contents.join("MacOS/LudyRudy");
    assert!(!bundled_app(&app));
    std::fs::write(contents.join("Info.plist"), []).unwrap();
    assert!(bundled_app(&app));
    assert!(!bundled_app(&contents.join("Resources/LudyRudy")));
    assert!(!bundled_app(
        &dir.path().join("target/release/ludyrudy-gpui")
    ));
}

#[cfg(windows)]
fn command(exe: &std::path::Path, minimized: bool) -> Result<Vec<u16>, String> {
    use std::os::windows::ffi::OsStrExt;
    const MAX_RUN_CHARS: usize = 260;
    let suffix = if minimized {
        "\" --login-minimized"
    } else {
        "\""
    };
    let cmd: Vec<_> = std::iter::once(b'"' as u16)
        .chain(exe.as_os_str().encode_wide())
        .chain(suffix.encode_utf16())
        .collect();
    if cmd.len() > MAX_RUN_CHARS {
        return Err("The app path is too long for Windows startup.".into());
    }
    Ok(cmd.into_iter().chain([0]).collect())
}

#[cfg(windows)]
fn startup_name(exe: &std::path::Path) -> &'static str {
    // The installer replaces Electron's executable in place. Electron keys its Run entry by AppUserModelID.
    if exe
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(std::ffi::OsStr::new("LudyRudy.exe")))
    {
        APP_ID
    } else {
        "LudyRudy GPUI"
    }
}

#[cfg(windows)]
fn windows_login(general: &Value, explicit: bool) -> Result<(), String> {
    use windows::{
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
            System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW},
        },
        core::{HSTRING, w},
    };
    let key = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let name = HSTRING::from(startup_name(&exe));
    if !explicit {
        use windows::Win32::System::Registry::{RRF_RT_REG_SZ, RegGetValueW};
        // A profile shared with Electron may only have an Electron login entry.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                &name,
                RRF_RT_REG_SZ,
                None,
                None,
                None,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        if status != ERROR_SUCCESS {
            return Err(format!(
                "Could not read Windows startup. {}",
                std::io::Error::from_raw_os_error(status.0 as i32)
            ));
        }
    }
    let enable = general["launchAtLogin"] == true;
    let status = if enable {
        let data = command(&exe, general["startMinimized"] == true)?;
        // The registry copies the UTF-16 buffer, including the trailing NUL.
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key,
                &name,
                REG_SZ.0,
                Some(data.as_ptr().cast()),
                std::mem::size_of_val(data.as_slice()) as u32,
            )
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, &name) }
    };
    if status == ERROR_SUCCESS || (!enable && status == ERROR_FILE_NOT_FOUND) {
        Ok(())
    } else {
        Err(format!(
            "Could not update Windows startup. {}",
            std::io::Error::from_raw_os_error(status.0 as i32)
        ))
    }
}

#[cfg(all(test, windows))]
#[test]
fn quoted_command_with_minimized_flag() {
    let path = std::path::Path::new(r"C:\User Apps\LudyRudy.exe");
    assert_eq!(startup_name(path), APP_ID);
    assert_ne!(
        startup_name(std::path::Path::new("ludyrudy-gpui.exe")),
        APP_ID
    );
    for (minimized, suffix) in [(false, ""), (true, " --login-minimized")] {
        let cmd = command(path, minimized).unwrap();
        assert_eq!(
            String::from_utf16(&cmd).unwrap(),
            format!("\"{}\"{suffix}\0", path.display())
        );
    }
    assert!(command(std::path::Path::new(&"x".repeat(260)), false).is_err());
}
