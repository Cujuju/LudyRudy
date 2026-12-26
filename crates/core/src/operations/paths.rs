use super::*;
use regex::Regex;
use std::sync::LazyLock;
static NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\pL\pN_.+@]+(?:[ -]+[\pL\pN_.+@-]+)*$").unwrap());

pub(super) fn valid(name: &str, windows: bool) -> bool {
    NAME.is_match(name) && !(windows && name.len() == 1 && name.as_bytes()[0].is_ascii_alphabetic())
}
pub(super) fn remote(value: &Value, windows: bool) -> Reply<&str> {
    let name = string(value)?;
    if valid(name, windows) {
        Ok(name)
    } else {
        Err("Invalid rclone remote name.".into())
    }
}
pub(super) fn relative(value: &str, root: bool, windows: bool) -> Reply<String> {
    if value.starts_with('/')
        || value.contains('\0')
        || windows && value.contains('\\')
        || value.split('/').any(|p| p == "..")
    {
        return Err("Invalid remote path.".into());
    }
    let path = value
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .collect::<Vec<_>>()
        .join("/");
    if !root && path.is_empty() {
        return Err("Select a file or directory below the remote root.".into());
    }
    Ok(path)
}
pub(super) fn join(a: &str, b: &str) -> String {
    if a.is_empty() {
        b.to_owned()
    } else if b.is_empty() {
        a.to_owned()
    } else {
        format!("{a}/{b}")
    }
}
pub(super) fn drive(s: &str) -> bool {
    s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.as_bytes().get(1) == Some(&b':')
}
pub(super) fn absolute(path: &str, windows: bool, mount: bool) -> Reply<String> {
    if path.contains('\0') {
        return Err("Invalid path.".into());
    }
    let path = if windows {
        path.replace('\\', "/")
    } else {
        path.to_owned()
    };
    let (root, tail) =
        if windows && drive(&path) && (path[2..].starts_with('/') || mount && path.len() == 2) {
            (format!("{}/", path[..2].to_uppercase()), &path[2..])
        } else if windows && path.starts_with("//") {
            let mut parts = path[2..].splitn(3, '/');
            let host = parts.next().unwrap_or_default();
            let share = parts.next().unwrap_or_default();
            if host.is_empty() || share.is_empty() {
                return Err("Invalid network share.".into());
            }
            (
                format!("//{host}/{share}/"),
                parts.next().unwrap_or_default(),
            )
        } else if !windows && path.starts_with('/') {
            ("/".to_string(), &path[1..])
        } else {
            return Err("Use an absolute path on the daemon host.".into());
        };
    let mut parts = Vec::new();
    for p in tail.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(p),
        }
    }
    if mount && parts.is_empty() && !(windows && drive(&path) && matches!(&path[2..], "" | "/")) {
        return Err("The filesystem root cannot be used as a mount point.".into());
    }
    let path = root + &parts.join("/");
    Ok(if windows {
        path.replace('/', "\\")
    } else {
        path
    })
}

pub(super) fn describe(fs: &str, windows: bool) -> (&str, Option<&str>, Option<&str>) {
    if windows && drive(fs) && fs[2..].starts_with(['/', '\\']) {
        return (fs, None, Some(fs));
    }
    if let Some((name, path)) = fs.split_once(':')
        && valid(name, false)
    {
        return (fs, Some(name), Some(path));
    }
    let backend = fs
        .strip_prefix(':')
        .unwrap_or(fs)
        .split([',', ':'])
        .next()
        .unwrap_or_default();
    if (fs.starts_with(':') || fs.starts_with(&format!("{backend},"))) && valid(backend, false) {
        let display = &fs[..backend.len() + usize::from(fs.starts_with(':'))];
        return (display, Some(display), None);
    }
    if fs.starts_with(':') || fs.contains(',') && fs.contains('=') {
        return ("Inline backend", None, None);
    }
    (fs, None, (!fs.is_empty()).then_some(fs))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_paths() {
        for escaped in ["..", "d/../a", "/d", "x\\a", "a\0"] {
            assert!(relative(escaped, true, true).is_err());
        }
        assert_eq!(absolute("g:", true, true).unwrap(), "G:\\");
        assert!(absolute("D:\\folder\\..", true, true).is_err());
        assert!(absolute("/one/..", false, true).is_err());
        assert_eq!(absolute("/one/../two", false, true).unwrap(), "/two");
        assert!(!valid("C", true));
        assert!(valid("c", false));
        assert!(!valid("x ", false));
        assert!(valid("東京 cloud", true));
        assert_eq!(
            describe("drive,token=x:foo", false),
            ("drive", Some("drive"), None)
        );
        assert_eq!(describe(":s3,password=secret:", true).0, ":s3");
        assert_eq!(describe("::é,password=secret:", true).0, "Inline backend");
    }
}
