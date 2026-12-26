//! Apply a user's explicit launch preference for this executable only.
use serde_json::Value;

pub fn supported() -> bool {
    cfg!(windows) && super::argument("--user-data-dir").is_none()
}

pub(crate) fn apply(general: &Value, explicit: bool) -> Result<(), String> {
    if !supported() {
        return Err("Launch at login is unavailable for this profile.".into());
    }
    #[cfg(windows)]
    return windows_login(general, explicit);
    #[cfg(not(windows))]
    {
        let _ = (general, explicit);
        unreachable!()
    }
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
fn windows_login(general: &Value, explicit: bool) -> Result<(), String> {
    use windows::{
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
            System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW},
        },
        core::w,
    };
    let key = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let name = w!("LudyRudy GPUI");
    if !explicit {
        use windows::Win32::System::Registry::{RRF_RT_REG_SZ, RegGetValueW};
        // A profile shared with Electron may only have an Electron login entry.
        if unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                RRF_RT_REG_SZ,
                None,
                None,
                None,
            )
        } != ERROR_SUCCESS
        {
            return Ok(());
        }
    }
    let enable = general["launchAtLogin"] == true;
    let status = if enable {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let data = command(&exe, general["startMinimized"] == true)?;
        // The registry copies the UTF-16 buffer, including the trailing NUL.
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                REG_SZ.0,
                Some(data.as_ptr().cast()),
                std::mem::size_of_val(data.as_slice()) as u32,
            )
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name) }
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
    for (minimized, suffix) in [(false, ""), (true, " --login-minimized")] {
        let cmd = command(path, minimized).unwrap();
        assert_eq!(
            String::from_utf16(&cmd).unwrap(),
            format!("\"{}\"{suffix}\0", path.display())
        );
    }
    assert!(command(std::path::Path::new(&"x".repeat(260)), false).is_err());
}
