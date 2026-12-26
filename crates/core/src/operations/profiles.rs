//! Profile edits never rewrite run records. Only creation and explicit binding adopt the live scope.
use super::*;

const CONNECT: &str = "Connect to rclone first.";
const INVALID_TARGET: &str = "Use an absolute path on the daemon host or a configured remote path.";

pub async fn offline(settings: &mut Value, method: &str, args: &Value) -> Reply {
    apply(settings, method, args, None, &[])
}

fn saved<'a>(settings: &'a Value, key: &str, id: &Value) -> Reply<&'a Value> {
    let id = string(id)?;
    let mut matches = array(&settings[key])?
        .iter()
        .filter(|v| !id.is_empty() && v["id"] == id);
    let record = matches.next().ok_or("Unknown saved profile.")?;
    if matches.next().is_some() {
        return Err("More than one saved profile has this ID. Repair the duplicate profiles before continuing.".into());
    }
    Ok(record)
}

pub(super) fn validate_job(
    job: &mut Value,
    existing: Option<&Value>,
    platform: Option<&str>,
    remotes: &[Value],
) -> Reply<()> {
    if !matches!(text(&job["mode"]), "copy" | "sync")
        || !array(&job["excludes"])?.iter().all(Value::is_string)
        || !job["enabled"].is_boolean()
        || !job["dryRunDefault"].is_boolean()
    {
        return Err("Invalid sync job.".into());
    }
    for field in ["source", "destination"] {
        let target = string(&job[field])?;
        if target.is_empty() || target.contains(['\r', '\n', '\0']) {
            return Err("Invalid job path.".into());
        }
        if platform.is_none() && existing.is_some_and(|v| v[field] == target) {
            continue;
        }
        if let Some(platform) = platform
            && let Ok(local) = paths::absolute(target, platform == "win32", false)
        {
            job[field] = json!(local);
            continue;
        }
        let (name, path) = target.split_once(':').ok_or(INVALID_TARGET)?;
        let drive = paths::drive(target) && path.starts_with(['/', '\\']);
        if !paths::valid(name, platform.is_none_or(|v| v == "win32"))
            || drive && !remotes.iter().any(|v| v["name"] == name)
        {
            return Err(INVALID_TARGET.into());
        }
    }
    if job["source"] == job["destination"] {
        return Err("The source and destination are the same.".into());
    }
    Ok(())
}

fn apply(
    settings: &mut Value,
    method: &str,
    args: &Value,
    status: Option<&Value>,
    remotes: &[Value],
) -> Reply {
    let binding = method == "bindProfile";
    let deleting = method.starts_with("delete");
    let key = match method {
        "listMountProfiles" => return Ok(settings["mounts"].clone()),
        "listJobs" => return Ok(settings["jobs"].clone()),
        "saveJob" | "deleteJob" => "jobs",
        "saveMountProfile" | "deleteMountProfile" => "mounts",
        "bindProfile" if status.is_none() => return Err(CONNECT.into()),
        "bindProfile" if args[0] == "job" => "jobs",
        "bindProfile" if args[0] == "mount" => "mounts",
        "bindProfile" => return Err("Unknown profile kind.".into()),
        _ => return Err(CONNECT.into()),
    };
    let input = &args[0];
    let requested = if binding {
        &args[1]
    } else if deleting {
        input
    } else {
        &input["id"]
    };
    let existing = if requested.is_null() && !binding && !deleting {
        None
    } else {
        Some(saved(settings, key, requested)?)
    };
    let mut profile = if binding {
        existing.ok_or("Unknown profile.")?.clone()
    } else {
        input.clone()
    };
    let profile_id = existing.map_or_else(id, |v| v["id"].clone());
    if !deleting {
        if !profile.is_object() || text(&profile["name"]).trim().is_empty() {
            return Err("Invalid profile name.".into());
        }
        profile["id"] = profile_id.clone();
        profile["configId"] = match existing {
            Some(old) if !binding => old["configId"].clone(),
            _ => status.ok_or(CONNECT)?["configId"].clone(),
        };
        let platform = status.and_then(|s| s["hostPlatform"].as_str());
        if key == "jobs" {
            validate_job(&mut profile, existing, platform, remotes)?;
        } else {
            mounts::validate_mount(&mut profile, settings, existing, platform)?;
        }
    }
    let rows = settings[key]
        .as_array_mut()
        .ok_or("Invalid profile settings.")?;
    rows.retain(|v| v["id"] != profile_id);
    if !deleting {
        rows.push(profile.clone());
    }
    Ok(if deleting || binding {
        Value::Null
    } else {
        profile
    })
}

impl Operations {
    pub(super) fn saved(&self, key: &str, id: &Value) -> Reply<Value> {
        saved(&self.settings, key, id).cloned()
    }
    pub(super) async fn profile(&mut self, method: &str, args: &Value) -> Reply {
        if method == "bindProfile" || method.starts_with("save") && args[0]["id"].is_null() {
            self.verify().await?;
            self.config()?;
        }
        let profile = apply(
            &mut self.settings,
            method,
            args,
            Some(&self.status),
            list(&self.remotes),
        )?;
        let mount = match method {
            "saveMountProfile" => Some(&profile["id"]),
            "deleteMountProfile" => Some(&args[0]),
            "bindProfile" if args[0] == "mount" => Some(&args[1]),
            _ => None,
        };
        if let Some(id) = mount {
            self.retries.remove(text(id));
            if method == "deleteMountProfile" {
                self.managed_mounts.remove(text(id));
            }
            self.refreshed = None;
        }
        Ok(profile)
    }
}
