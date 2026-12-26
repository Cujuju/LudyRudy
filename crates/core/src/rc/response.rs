use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

static HTTP_STATUS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:http(?:/\d(?:\.\d)?)?|status(?:\s*code)?|googleapi: error)[\s:=]+(\d{3})\b",
    )
    .unwrap()
});
static PERMANENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"(?i)\b(?:invalid_grant|didn't find section in config file|missing config(?:uration)? section|config(?:uration)? section (?:not found|is missing)|",
    r"invalid mount (?:option|type)|mount (?:option|type)[^\n]*(?:not registered|invalid|not supported)|daemon option not supported over the API|",
    r"object not found|directory not found|file does not exist)\b"
)).unwrap()
});
static TRANSIENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"(?i)\b(?:no such host|server misbehaving|temporary failure in name resolution|lookup [^\n]*(?:timeout|timed? out)|",
    r"temporary error during hostname resolution|wsatry_again|network is unreachable|no route to host|host is unreachable|unreachable network|",
    r"connection (?:refused|reset|timed out)|i/o timeout|tls handshake timeout|context deadline exceeded|unexpected eof|wsarecv|wsasend|connectex)\b"
)).unwrap()
});

pub fn transient_mount(code: u16, error: &str) -> bool {
    if PERMANENT.is_match(error) {
        return false;
    }
    let mut transient = TRANSIENT.is_match(error);
    for status in std::iter::once(code).chain(
        HTTP_STATUS
            .captures_iter(error)
            .filter_map(|c| c[1].parse().ok()),
    ) {
        match status {
            401 | 403 => return false,
            408 | 429 | 502..=504 => transient = true,
            _ => {}
        }
    }
    transient
}
fn text(v: &Value) -> bool {
    v.as_str().is_some_and(|s| !s.is_empty())
}
fn id(v: &Value) -> bool {
    v.as_u64().is_some_and(|n| n > 0)
}
fn every(v: &Value, check: fn(&Value) -> bool) -> bool {
    v.as_array().is_some_and(|a| a.iter().all(check))
}
fn nullable(v: Option<&Value>, check: fn(&Value) -> bool) -> bool {
    v.is_some_and(|v| v.is_null() || check(v))
}
fn strings(v: &Value) -> bool {
    v.as_object()
        .is_some_and(|m| m.values().all(Value::is_string))
}
fn entry(v: &Value) -> bool {
    v["Path"].is_string()
        && v["Name"].is_string()
        && v["Size"].is_number()
        && v["IsDir"].is_boolean()
        && ["MimeType", "ModTime", "ID", "Tier", "Encrypted"]
            .iter()
            .all(|k| v.get(*k).is_none_or(Value::is_string))
}
fn transfer(v: &Value) -> bool {
    v["name"].is_string()
        && v["size"].is_number()
        && ["srcFs", "dstFs"]
            .iter()
            .all(|k| v[k].is_null() || v[k].is_string())
}
pub fn valid(method: &str, asynchronous: bool, v: &Value) -> bool {
    if !v.is_object() {
        return false;
    }
    if asynchronous {
        return id(&v["jobid"]) && v.get("executeId").is_none_or(text);
    }
    match method {
        "core/version" => text(&v["version"]) && v.get("os").is_none_or(Value::is_string),
        "core/command" => v["error"].is_boolean() && v["result"].is_string(),
        "core/obscure" => text(&v["obscured"]),
        "core/pid" => id(&v["pid"]),
        "core/stats" => {
            [
                "bytes",
                "totalBytes",
                "speed",
                "transfers",
                "totalTransfers",
                "checks",
                "errors",
            ]
            .iter()
            .all(|k| v[k].is_number())
                && nullable(v.get("eta"), Value::is_number)
                && (v["transferring"].is_null()
                    || every(&v["transferring"], |t| {
                        transfer(t)
                            && t.get("bytes").is_none_or(Value::is_number)
                            && t.get("speed").is_none_or(Value::is_number)
                            && (t["eta"].is_null() || t["eta"].is_number())
                    }))
        }
        "core/transferred" => nullable(v.get("transferred"), |a| {
            every(a, |t| {
                transfer(t)
                    && t["bytes"].is_number()
                    && t["checked"].is_boolean()
                    && t["started_at"].is_string()
                    && t["completed_at"].is_string()
                    && t.get("error").is_none_or(Value::is_string)
            })
        }),
        "core/bwlimit" => {
            text(&v["rate"])
                && ["bytesPerSecondTx", "bytesPerSecondRx"]
                    .iter()
                    .all(|k| v.get(*k).is_none_or(Value::is_number))
        }
        "config/listremotes" => nullable(v.get("remotes"), |a| every(a, text)),
        "config/dump" => v.as_object().unwrap().values().all(strings),
        "config/get" => strings(v),
        "config/paths" => v["config"].is_string(),
        "config/providers" => every(&v["providers"], |p| {
            text(&p["Name"])
                && p["Description"].is_string()
                && text(&p["Prefix"])
                && nullable(p.get("Options"), |a| every(a, |o| text(&o["Name"])))
        }),
        "mount/listmounts" => nullable(v.get("mountPoints"), |a| {
            every(a, |m| {
                text(&m["Fs"])
                    && text(&m["MountPoint"])
                    && m.get("MountedOn").is_none_or(Value::is_string)
            })
        }),
        "mount/types" => nullable(v.get("mountTypes"), |a| every(a, text)),
        "mount/mount" => v.get("mountPoint").is_none_or(text),
        "vfs/list" => nullable(v.get("vfses"), |a| every(a, text)),
        "vfs/stats" => {
            v["inUse"].is_number()
                && v["metadataCache"]["files"].is_number()
                && v["metadataCache"]["dirs"].is_number()
        }
        "vfs/refresh" => strings(&v["result"]),
        "operations/list" => nullable(v.get("list"), |a| every(a, entry)),
        "operations/stat" => nullable(v.get("item"), entry),
        "operations/fsinfo" => {
            v.get("Name").is_none_or(Value::is_string)
                && v.get("Root").is_none_or(Value::is_string)
                && v.get("Features").is_none_or(|f| {
                    f.is_object()
                        && ["CaseInsensitive", "BucketBased", "BucketBasedRootOK"]
                            .iter()
                            .all(|k| f.get(*k).is_none_or(Value::is_boolean))
                })
        }
        "operations/about" => ["total", "used", "free", "trashed", "other"]
            .iter()
            .all(|k| v[k].is_null() || v[k].is_number()),
        "sync/copy" | "sync/sync" => id(&v["jobid"]) && v.get("executeId").is_none_or(text),
        "job/list" => every(&v["jobids"], id) && v.get("executeId").is_none_or(text),
        "job/status" => {
            v["finished"].is_boolean()
                && v["success"].is_boolean()
                && v.get("executeId").is_none_or(text)
                && v.get("error").is_none_or(Value::is_string)
                && (v["output"].is_null() || v["output"].is_object())
        }
        _ => true,
    }
}

pub fn diagnostic(method: &str, error: &str, immutable: bool) -> Option<&'static str> {
    match error {
        "immutable file modified" | "is a directory not a file" | "is a file not a directory"
            if immutable =>
        {
            Some("The destination already exists.")
        }
        "object not found" => Some("The file was not found. Check the remote path."),
        "file does not exist" => Some("The path was not found."),
        "directory not found" | "error in ListJSON: directory not found" => {
            Some("The directory was not found. Check the remote path.")
        }
        "mount option specified is not registered, or is invalid" => {
            Some("Choose a mount type supported by the daemon.")
        }
        "daemon option not supported over the API" => {
            Some("Remove the daemon option from the mount profile.")
        }
        "mount not found" => Some("The mount is no longer active."),
        "job not found" => Some("The daemon no longer has this job."),
        e if e.starts_with("didn't find section in config file (") => {
            Some("The remote is missing from the daemon configuration.")
        }
        e if method.starts_with("vfs/") && e.starts_with("no VFS found with name ") => {
            Some("The mount cache is no longer active.")
        }
        e if method.starts_with("vfs/") && e.starts_with("more than one VFS active with name ") => {
            Some("More than one mount cache matches this filesystem.")
        }
        _ => None,
    }
}
