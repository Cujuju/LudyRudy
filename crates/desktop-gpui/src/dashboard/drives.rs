mod map;
use super::*;
fn daemon_host(d: &Value) -> String {
    if d["mode"] == "managed" {
        return "this computer".into();
    }
    let name = string(&d["endpoint"])
        .split_once("://")
        .and_then(|(_, s)| s.split('/').next())
        .unwrap_or("the rclone host");
    match string(&d["hostPlatform"]) {
        "" => name.into(),
        platform => format!(
            "{name} · {}",
            match platform {
                "win32" => "Windows",
                "darwin" => "macOS",
                "linux" => "Linux",
                other => other,
            }
        ),
    }
}
fn matches_mount(spec: &str, remote: &str, path: &str) -> bool {
    let Some((name, dir)) = spec.split_once(':') else {
        return false;
    };
    let dir = dir.trim_matches('/');
    let path = path.trim_matches('/');
    !name.is_empty()
        && name == remote
        && (path.is_empty()
            || dir == path
            || dir
                .strip_prefix(path)
                .is_some_and(|tail| tail.starts_with('/')))
}
fn host(t: Theme) -> Img {
    art(format!(r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="88" viewBox="0 0 120 88">
    <defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="{}"/><stop offset=".5" stop-color="{}"/><stop offset="1" stop-color="{}"/></linearGradient></defs>
    <rect x="11" y="5" width="98" height="67" rx="6" fill="{}" stroke="{}" stroke-width="2"/>
    <rect x="15" y="9" width="90" height="58" rx="3" fill="url(#bg)"/>
    <path d="M15 57Q37 20 60 39T105 32V54Q79 70 56 52T15 65Z" fill="{}" opacity=".32"/>
    <path d="M15 45Q31 74 60 48T105 38V52Q92 74 65 57T15 62Z" fill="{}" opacity=".38"/>
    <path d="M2 72H118Q117 79 108 79H12Q3 79 2 72" fill="{}"/></svg>"##,
        hex(t.accent_light),hex(t.input),hex(t.background),hex(t.background),hex(t.secondary),hex(t.accent_light),hex(t.green),hex(t.secondary)))
        .w(px(115.)).h(px(84.))
}
struct Route<'a> {
    p: &'a Value,
    m: &'a Value,
    r: &'a Value,
    name: String,
    remote: String,
    path: String,
    kind: String,
    target: String,
}
impl<'a> Route<'a> {
    fn new(p: &'a Value, m: &'a Value, remotes: &'a [Value]) -> Self {
        let (remote, path) = if p.is_null() {
            string(&m["fs"]).split_once(':').unwrap_or_default()
        } else {
            (string(&p["remote"]), string(&p["remotePath"]))
        };
        let r = remotes
            .iter()
            .find(|r| r["name"] == remote)
            .unwrap_or(&Value::Null);
        let target = if r["isCrypt"] == true {
            r["config"]["remote"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("Unavailable")
                .to_owned()
        } else {
            format!("{remote}:{path}")
        };
        Self {
            p,
            m,
            r,
            name: p["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| string(&m["mountPoint"]))
                .into(),
            remote: remote.into(),
            path: path.into(),
            target,
            kind: storage_provider(r, remotes).to_owned(),
        }
    }
    fn active(&self) -> bool {
        !self.m.is_null()
    }
    fn activity(&self, data: &Value) -> (usize, f64) {
        list(&data["stats"]["transferring"])
            .iter()
            .filter(|tr| {
                ["srcFs", "dstFs"]
                    .iter()
                    .any(|k| matches_mount(string(&tr[k]), &self.remote, &self.path))
            })
            .fold((0, 0.), |(n, s), tr| {
                (n + 1, s + tr["speed"].as_f64().unwrap_or_default())
            })
    }
    fn color(&self, t: Theme) -> Hsla {
        if !self.active() {
            t.secondary
        } else if self.r["isCrypt"] == true {
            t.green
        } else {
            t.accent_light
        }
    }
}

impl Desktop {
    fn drive_details(&self, route: &Route, cx: &mut Context<Self>) -> Stateful<Div> {
        let t = self.theme;
        let r = route;
        let remote = r.remote.clone();
        let path = r.path.clone();
        let mount = if r.active() {
            &r.m["mountPoint"]
        } else {
            &r.p["mountPoint"]
        };
        let (action, method, id) = if r.active() {
            ("Unmount", "unmount", &r.m["id"])
        } else if r.p["configId"].is_null() || r.p["configId"] != self.data["daemon"]["configId"] {
            ("Bind", "bindProfile", &r.p["id"])
        } else {
            ("Mount drive", "mountProfile", &r.p["id"])
        };
        let args = if method == "bindProfile" {
            json!(["mount", id])
        } else {
            json!([id])
        };
        let encrypted = r.r["isCrypt"] == true;
        let (count, speed) = r.activity(&self.data);
        self.card()
            .id("mount-details")
            .overflow_y_scroll()
            .flex_none()
            .bg(t.sunken)
            .w(px(290.))
            .p_3()
            .gap_1()
            .child(
                self.muted("MOUNT DETAILS")
                    .font_weight(FontWeight::SEMIBOLD),
            )
            .child(
                row()
                    .child(drive(r.color(t), 24., t))
                    .child(bold(r.name.clone()))
                    .child(
                        self.muted(if r.active() { "mounted" } else { "Saved" })
                            .ml_auto()
                            .text_color(r.color(t))
                            .bg(r.color(t).opacity(0.12))
                            .border_1()
                            .border_color(r.color(t).opacity(0.38))
                            .rounded_sm()
                            .px_2(),
                    ),
            )
            .child(
                row()
                    .justify_between()
                    .child(
                        row()
                            .gap_1()
                            .px_2()
                            .rounded_full()
                            .border_1()
                            .border_color(r.color(t).opacity(0.4))
                            .text_size(px(11.))
                            .child(icon("activity", 12., r.color(t)))
                            .child(format!("{count} active"))
                            .when(count > 0, |d| d.child(format!("{}/s", bytes(speed)))),
                    )
                    .child(self.muted(format!("VFS cache  {}", string(&r.p["vfsCacheMode"])))),
            )
            .child(
                row()
                    .justify_between()
                    .border_t_1()
                    .border_color(t.border)
                    .p_1()
                    .child(
                        col().gap_0().child(self.muted("Mount point")).child(
                            row()
                                .child(icon("hard-drive", 14., t.secondary))
                                .child(bold(text(mount))),
                        ),
                    )
                    .child(
                        if method == "mountProfile"
                            && (r.r.is_null()
                                || !storage::mount_type_available(
                                    &self.data,
                                    string(&r.p["mountType"]),
                                ))
                        {
                            self.muted("Mount unavailable").into_any_element()
                        } else if method == "bindProfile" && !r.p["configId"].is_null() {
                            self.confirm_action(
                                "dash-mount",
                                action,
                                "Move this mount to the current rclone configuration?",
                                method,
                                args,
                                cx,
                            )
                            .into_any_element()
                        } else {
                            self.command("dash-mount", action, method, args, cx)
                                .into_any_element()
                        },
                    ),
            )
            .child(
                row()
                    .justify_between()
                    .child(
                        col().gap_0().child(self.muted("Access")).child(
                            row()
                                .text_color(t.accent_light)
                                .child(icon(
                                    if encrypted {
                                        "lock-keyhole"
                                    } else {
                                        "arrow-left-right"
                                    },
                                    15.,
                                    t.accent_light,
                                ))
                                .child(if encrypted { "Encrypted" } else { "Direct" }),
                        ),
                    )
                    .p_1()
                    .rounded_sm()
                    .bg(t.accent.opacity(0.11))
                    .when(encrypted, |d| {
                        d.child(
                            col()
                                .gap_0()
                                .items_end()
                                .text_size(px(10.))
                                .line_height(px(15.))
                                .text_color(t.secondary)
                                .child(format!("{} filenames", string(&r.r["filenameEncryption"])))
                                .child(if r.r["directoryNameEncryption"] == true {
                                    "Directory names encrypted"
                                } else {
                                    "Directory names visible"
                                }),
                        )
                    }),
            )
            .child(
                row()
                    .justify_between()
                    .p_1()
                    .border_t_1()
                    .border_color(t.border)
                    .child(
                        col().gap_0().child(self.muted("Storage target")).child(
                            row()
                                .child(self.logo(&r.kind, 16.))
                                .child(bold(r.target.clone())),
                        ),
                    )
                    .child(self.icon_button(
                        "dash-browse",
                        "folder-open",
                        "Browse",
                        true,
                        cx,
                        move |s, cx| s.browse_to(&remote, &path, "", cx),
                    )),
            )
            .when(self.data["daemon"]["attached"] == true, |d| {
                d.child(
                    self.muted(format!("Path on {}", daemon_host(&self.data["daemon"])))
                        .text_size(px(11.)),
                )
            })
    }
}

#[test]
fn mount_paths_observe_segment_boundaries() {
    assert!(matches_mount("cloud:/Pictures/2026/", "cloud", "Pictures/"));
    assert!(!matches_mount("cloud:Pictures-old", "cloud", "Pictures"));
    assert!(!matches_mount("drive:Pictures", "cloud", "Pictures"));
}
