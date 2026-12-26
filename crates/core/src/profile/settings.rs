use serde_json::{Value, json};

const CACHE: &[&str] = &["off", "minimal", "writes", "full"];
const THEMES: &[&str] = &[
    "system",
    "dark",
    "tonal",
    "oled",
    "nord",
    "dracula",
    "mocha",
    "solarized-dark",
    "light",
    "latte",
    "solarized-light",
];
const MINUTES_PER_DAY: i64 = 24 * 60;

pub fn defaults() -> Value {
    json!({
        "general":{"theme":"system","sidebarIcons":"glass","closeToTray":false,"minimizeToTray":false,
            "sidebarCollapsed":true,"launchAtLogin":false,"startMinimized":false},
        "daemon":{"binaryPath":"","configPath":"","endpoint":"","autoStart":true,"defaultVfsCacheMode":"off",
            "defaultCacheDir":"","bwLimit":"off"},
        "notifications":{"delivery":"overlay","style":"tray","dripLip":false,"consoleLines":3,"position":"auto",
            "trayVisible":3,"durationMs":6000,"maxKept":8,"daemonErrors":true},
        "updates":{"autoCheck":true,"autoInstall":"off","installMinute":180,"channel":"stable"},
        "jobs":[],"mounts":[]
    })
}

fn populate(output: &mut Value, input: &Value) {
    for (key, v) in output.as_object_mut().unwrap() {
        let candidate = &input[key];
        if (v.is_number() && candidate.is_number())
            || (v.is_boolean() && candidate.is_boolean())
            || (v.is_string() && candidate.is_string())
            || (v.is_null() && candidate.is_string())
        {
            *v = candidate.clone();
        } else if v.is_array() {
            *v = Value::Array(
                candidate
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|x| x.is_string())
                    .cloned()
                    .collect(),
            );
        }
    }
}

fn choice(value: &mut Value, options: &[&str]) {
    if !value.as_str().is_some_and(|s| options.contains(&s)) {
        *value = json!(options[0])
    }
}

fn clamp(value: &mut Value, min: i64, max: i64) {
    *value = json!((value.as_f64().unwrap().round() as i64).clamp(min, max));
}

fn profiles(input: &Value, mount: bool) -> Value {
    let template = if mount {
        json!({"id":"","name":"","remote":"","remotePath":"","configId":null,"mountPoint":"","autoMount":false,
            "vfsCacheMode":"off","vfsCacheMaxSize":"","vfsCacheMaxAge":"","readOnly":false,"extraFlags":[]})
    } else {
        json!({"id":"","name":"","mode":"copy","configId":null,"source":"","destination":"",
            "excludes":[],"dryRunDefault":true,"enabled":false})
    };
    let required = if mount {
        ["id", "remote", "mountPoint"]
    } else {
        ["id", "source", "destination"]
    };
    Value::Array(
        input
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| {
                required
                    .iter()
                    .all(|k| p[*k].as_str().is_some_and(|s| !s.is_empty()))
            })
            .map(|p| {
                let mut out = template.clone();
                populate(&mut out, p);
                if mount {
                    choice(&mut out["vfsCacheMode"], CACHE);
                    if p["mountType"].is_string() {
                        out["mountType"] = p["mountType"].clone()
                    }
                    for (field, group) in [("mountOpts", "mount"), ("vfsOpts", "vfs")] {
                        if let Some(options) = p[field].as_object() {
                            let mut valid = options.clone();
                            valid.retain(|key, value| {
                                crate::operations::valid_mount_option(group, key, value)
                            });
                            if !valid.is_empty() {
                                out[field] = Value::Object(valid);
                            }
                        }
                    }
                } else {
                    choice(&mut out["mode"], &["copy", "sync"])
                }
                out
            })
            .collect(),
    )
}

pub fn normalize(input: &Value) -> Value {
    let mut out = defaults();
    for section in ["general", "daemon", "updates", "notifications"] {
        populate(&mut out[section], &input[section]);
    }
    choice(&mut out["general"]["theme"], THEMES);
    choice(
        &mut out["general"]["sidebarIcons"],
        &["glass", "relay", "neon-ink", "tiles"],
    );
    choice(&mut out["daemon"]["defaultVfsCacheMode"], CACHE);
    choice(&mut out["updates"]["channel"], &["stable", "nightly"]);
    choice(
        &mut out["updates"]["autoInstall"],
        &["off", "now", "scheduled", "restart"],
    );
    clamp(&mut out["updates"]["installMinute"], 0, MINUTES_PER_DAY - 1);
    let notices = &mut out["notifications"];
    choice(&mut notices["delivery"], &["overlay", "system", "both"]);
    choice(&mut notices["style"], &["tray", "drip", "console"]);
    choice(
        &mut notices["position"],
        &[
            "auto",
            "top-left",
            "top-center",
            "top-right",
            "bottom-left",
            "bottom-center",
            "bottom-right",
        ],
    );
    clamp(&mut notices["consoleLines"], 2, 8);
    clamp(&mut notices["maxKept"], 1, 50);
    let max = notices["maxKept"].as_i64().unwrap();
    clamp(&mut notices["trayVisible"], 1, max);
    if notices["durationMs"].as_f64().unwrap() < 0.0 {
        notices["durationMs"] = defaults()["notifications"]["durationMs"].take()
    }
    out["jobs"] = profiles(&input["jobs"], false);
    out["mounts"] = profiles(&input["mounts"], true);
    out
}
