//! Follow the desktop clock preference once per launch, as in the Electron preload.
use std::sync::LazyLock;
static CLOCK_24: LazyLock<bool> = LazyLock::new(system_clock);

pub fn date_time() -> &'static str {
    if *CLOCK_24 {
        "%b %-d, %Y, %H:%M"
    } else {
        "%b %-d, %Y, %-I:%M %p"
    }
}
pub fn time(seconds: bool) -> &'static str {
    match (*CLOCK_24, seconds) {
        (true, true) => "%H:%M:%S",
        (true, false) => "%H:%M",
        (false, true) => "%-I:%M:%S %p",
        (false, false) => "%-I:%M %p",
    }
}

#[cfg(windows)]
fn system_clock() -> bool {
    use windows::{
        Win32::Globalization::{GetLocaleInfoEx, LOCALE_SSHORTTIME},
        core::PCWSTR,
    };
    let mut pattern = [0; 128];
    // A null locale selects the current user, including regional time overrides.
    let length = unsafe { GetLocaleInfoEx(PCWSTR::null(), LOCALE_SSHORTTIME, Some(&mut pattern)) };
    length > 0 && pattern.contains(&u16::from(b'H'))
}

#[cfg(unix)]
fn read(program: &str, args: &[&str]) -> Option<String> {
    let output = std::process::Command::new(program)
        .args(args)
        .env_remove(ludyrudy_core::profile::AUTH_ENV)
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(target_os = "macos")]
fn system_clock() -> bool {
    let pref = |key| read("/usr/bin/defaults", &["read", "-g", key]);
    let force = pref("AppleICUForce24HourTime");
    if force.as_deref() == Some("1") {
        return true;
    }
    if force.as_deref() == Some("0") || pref("AppleICUForce12HourTime").as_deref() == Some("1") {
        return false;
    }
    // macOS date uses the user's region for the locale's preferred time representation.
    let pattern = read("/bin/date", &["-j", "-f", "%H", "17", "+%X"]);
    pattern.is_some_and(|p| p.contains("17"))
}
#[cfg(target_os = "linux")]
fn system_clock() -> bool {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_lowercase();
    let setting = |schema, key| read("gsettings", &["get", schema, key]);
    if desktop.contains("cinnamon") {
        match setting("org.cinnamon.desktop.interface", "clock-use-24h").as_deref() {
            Some("true") => return true,
            Some("false") => return false,
            _ => {}
        }
    }
    if [
        "gnome", "unity", "ubuntu", "budgie", "pantheon", "pop", "cosmic",
    ]
    .iter()
    .any(|name| desktop.contains(name))
    {
        match setting("org.gnome.desktop.interface", "clock-format").as_deref() {
            Some("'24h'") => return true,
            Some("'12h'") => return false,
            _ => {}
        }
    }
    let pattern = read("locale", &["t_fmt"]).unwrap_or_default();
    !["%r", "%I", "%l", "%p"]
        .iter()
        .any(|key| pattern.contains(key))
}
