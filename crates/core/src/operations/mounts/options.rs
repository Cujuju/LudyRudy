use super::*;
use regex::Regex;
use std::sync::LazyLock;

static DURATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:off|[+-]?(?:\d+(?:\.\d*)?|\.\d+)|[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|[uµμ]s|ms|[smhdwMy]))+)$").unwrap()
});
static SIZE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:off|\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:[kmgtpe](?:iB?)?|B)?)$")
        .unwrap()
});

pub(crate) fn valid(group: &str, key: &str, v: &Value) -> bool {
    if text(v).chars().any(char::is_control) {
        return false;
    }
    match (group, key) {
        ("mount", "VolumeName" | "DeviceName") | ("vfs", "MetadataExtension") => v.is_string(),
        ("mount", "AttrTimeout")
        | (
            "vfs",
            "DirCacheTime" | "PollInterval" | "WriteBack" | "CachePollInterval" | "HandleCaching"
            | "WriteWait" | "ReadWait",
        ) => DURATION.is_match(text(v)),
        ("mount", "MaxReadAhead")
        | (
            "vfs",
            "ChunkSize" | "ChunkSizeLimit" | "ReadAhead" | "CacheMinFreeSpace"
            | "DiskSpaceTotalSize",
        ) => SIZE.is_match(text(v)),
        ("mount", "CaseInsensitive") => matches!(text(v), "true" | "false"),
        ("vfs", "ChunkStreams") => v.is_u64(),
        ("vfs", "UID" | "GID") => v.as_u64().is_some_and(|n| u32::try_from(n).is_ok()),
        ("vfs", "DirPerms" | "FilePerms" | "LinkPerms" | "Umask") => {
            !text(v).is_empty()
                && text(v).trim_start_matches('0').len() <= 4
                && text(v).bytes().all(|b| matches!(b, b'0'..=b'7'))
        }
        (
            "mount",
            "NetworkMode" | "DirectIO" | "DefaultPermissions" | "AllowOther" | "AllowNonEmpty"
            | "AllowRoot" | "AllowIDMap" | "AsyncRead" | "WritebackCache" | "NoAppleDouble"
            | "NoAppleXattr" | "DebugFUSE",
        )
        | (
            "vfs",
            "FastFingerprint" | "NoChecksum" | "NoModTime" | "NoSeek" | "Links" | "Refresh"
            | "UsedIsSize" | "CaseInsensitive" | "BlockNormDupes",
        ) => v.is_boolean(),
        _ => false,
    }
}
fn map(profile: &Value, group: &str) -> Reply {
    let mut result = json!({});
    if let Some(value) = profile.get(format!("{group}Opts")) {
        for (key, val) in value.as_object().ok_or("Invalid mount options.")? {
            if !valid(group, key, val) {
                return Err(format!("Invalid {group} option {key}."));
            }
            result[key] = if group == "mount" && key == "CaseInsensitive" {
                json!(val == "true")
            } else {
                val.clone()
            };
        }
    }
    Ok(result)
}
pub(super) fn build(profile: &Value, path: &str, windows: bool) -> Reply {
    let mut mount = map(profile, "mount")?;
    let mut vfs = map(profile, "vfs")?;
    if let Some(flags) = profile.get("extraFlags") {
        if !array(flags)?.iter().all(Value::is_string) {
            return Err("Invalid mount flags.".into());
        }
        mount["ExtraFlags"] = flags.clone();
    } else {
        mount["ExtraFlags"] = json!([]);
    }
    if !matches!(
        text(&profile["vfsCacheMode"]),
        "off" | "minimal" | "writes" | "full"
    ) {
        return Err("Invalid VFS cache mode.".into());
    }
    vfs["CacheMode"] = profile["vfsCacheMode"].clone();
    vfs["ReadOnly"] = json!(profile["readOnly"] == true);
    for (key, field) in [
        ("CacheMaxSize", "vfsCacheMaxSize"),
        ("CacheMaxAge", "vfsCacheMaxAge"),
    ] {
        if !text(&profile[field]).is_empty() {
            vfs[key] = profile[field].clone();
        }
    }
    let mut request =
        json!({"fs":source(profile,windows)?,"mountPoint":path,"mountOpt":mount,"vfsOpt":vfs});
    if !text(&profile["mountType"]).is_empty() {
        request["mountType"] = profile["mountType"].clone();
    }
    Ok(request)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typed_options() {
        let profile = json!({"remote":"drive","remotePath":"","vfsCacheMode":"writes","mountOpts":{"CaseInsensitive":"false"},"vfsOpts":{"CaseInsensitive":true}});
        let params = build(&profile, "X:", true).unwrap();
        assert_eq!(params["mountOpt"]["CaseInsensitive"], false);
        assert_eq!(params["vfsOpt"]["CaseInsensitive"], true);
        assert!(!valid("vfs", "DirPerms", &json!("888")));
        assert!(valid("vfs", "WriteBack", &json!("2h15m")));
        assert!(!valid("vfs", "IgnoreExisting", &json!(true)));
    }
}
