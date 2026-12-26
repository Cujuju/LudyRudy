mod drives;
mod graph;
mod summary;
use super::*;
use crate::storage::controls::{bold, text, time};
use crate::storage::provider_name;

const COMPACT_WIDTH: f32 = 750.;

fn storage_provider<'a>(mut remote: &'a Value, remotes: &'a [Value]) -> &'a str {
    let mut seen = HashSet::new();
    while remote["isCrypt"] == true {
        if !seen.insert(string(&remote["name"])) {
            return "unknown";
        }
        let target = string(&remote["targetRemote"]);
        if target.is_empty() {
            return if remote["targetPath"].is_null() {
                "unknown"
            } else {
                "local"
            };
        }
        if let Some(kind) = target.strip_prefix(':') {
            return kind;
        }
        let Some(next) = remotes.iter().find(|r| r["name"] == target) else {
            return "unknown";
        };
        remote = next;
    }
    remote["type"].as_str().unwrap_or("unknown")
}

#[test]
fn storage_provider_follows_crypt_targets_and_stops_at_cycles() {
    let mut remotes = [
        json!({"name":"a","isCrypt":true,"targetRemote":"b"}),
        json!({"name":"b","isCrypt":true,"targetRemote":"base"}),
        json!({"name":"base","type":"onedrive"}),
    ];
    assert_eq!(
        provider_name(storage_provider(&remotes[0], &remotes)),
        "OneDrive"
    );
    for (target, kind) in [("a", "unknown"), ("missing", "unknown"), (":s3", "s3")] {
        remotes[1]["targetRemote"] = json!(target);
        assert_eq!(storage_provider(&remotes[0], &remotes), kind);
    }
    remotes[1] = json!({"name":"b","isCrypt":true,"targetPath":"/data"});
    assert_eq!(storage_provider(&remotes[0], &remotes), "local");
}

impl Desktop {
    fn dash_section(
        &self,
        label: &'static str,
        page: Option<&'static str>,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        self.card()
            .id(label)
            .debug_selector(|| label.into())
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .child(
                row()
                    .justify_between()
                    .min_h(px(36.))
                    .py_1()
                    .gap_3()
                    .when(self.page_width() <= COMPACT_WIDTH, |d| {
                        d.flex_wrap().gap_1()
                    })
                    .flex_none()
                    .px_4()
                    .border_b_1()
                    .border_color(t.border)
                    .child(
                        bold(label)
                            .flex_none()
                            .font_weight(FontWeight::BOLD)
                            .text_size(px(15.)),
                    )
                    .when_some(page, |h, p| {
                        h.child(
                            div()
                                .id(format!("go-{p}"))
                                .debug_selector(|| format!("go-{p}"))
                                .flex_none()
                                .hover(|d| d.underline())
                                .role(Role::Button)
                                .aria_label(format!("View {}", p.to_lowercase()))
                                .focusable()
                                .tab_stop(true)
                                .focus_visible(move |d| d.shadow(t.focus_ring()))
                                .cursor_pointer()
                                .text_color(t.accent_light)
                                .on_click(cx.listener(move |s, _, _, cx| s.navigate(p, cx)))
                                .child(format!("View {}", p.to_lowercase())),
                        )
                    }),
            )
    }

    pub(crate) fn dashboard(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let mut page = col()
            .id("dashboard")
            .size_full()
            .gap_2()
            .overflow_y_scroll();
        let remotes = list(&self.data["remotes"]);
        if let Some(guide) = self.setup_guide(cx) {
            page = page.child(guide);
        }
        let mut activity = self.dash_section("Transfer activity", Some("Transfers"), cx);
        let transfers = list(&self.data["stats"]["transferring"]);
        for (index, item) in transfers.iter().enumerate() {
            activity = activity.child(
                col()
                    .debug_selector(move || format!("activity-{index}"))
                    .flex_none()
                    .when(index + 1 < transfers.len(), |d| {
                        d.border_b_1().border_color(t.border)
                    })
                    .px_4()
                    .py_2()
                    .gap_1()
                    .child(
                        row().child(icon("activity", 15., t.accent_light)).child(
                            bold(text(&item["name"]))
                                .min_w_0()
                                .font_weight(FontWeight::BOLD)
                                .when(cfg!(windows), |d| d.font_family("Consolas")),
                        ),
                    )
                    .child(self.muted(format!(
                        "{} / {} transferred",
                        graph::speed(&item["speed"]),
                        crate::storage::controls::size(&item["bytes"])
                    )))
                    .child(self.bar(
                        ("progress", index),
                        text(&item["name"]),
                        item["bytes"].as_f64().unwrap_or_default(),
                        item["size"].as_f64().unwrap_or_default(),
                    )),
            );
        }
        if transfers.is_empty() {
            activity = activity.child(self.muted("No active transfers.").px_4().py_3())
        }
        let mut storage = self.dash_section("Remotes and storage", Some("Storage"), cx);
        if remotes.is_empty() {
            storage = storage.child(if self.data["daemon"]["state"] == "running" {
                row()
                    .px_4()
                    .py_3()
                    .flex_wrap()
                    .child(self.muted(if self.data["stale"]["remotes"].is_null() {
                        "No remotes connected yet."
                    } else {
                        "Remote status is temporarily unavailable."
                    }))
                    .child(
                        self.button("dashboard-add-remote", "Add remote", false, cx, |s, cx| {
                            s.open_remote(Value::Null, cx)
                        }),
                    )
            } else {
                self.muted("Connect to rclone to see configured remotes.")
                    .p_4()
            });
        }
        for (i, r) in remotes.iter().enumerate() {
            storage = storage.child(
                self.storage_row(r, window, cx)
                    .when(i + 1 < remotes.len(), |d| {
                        d.border_b_1().border_color(t.border)
                    }),
            );
        }
        let mut runs = self.dash_section("Recent job runs", None, cx);
        let recent = list(&self.data["runs"]);
        if recent.is_empty() {
            runs = runs.child(self.muted("No job runs yet.").px_4().py_3());
        }
        let recent = &recent[..recent.len().min(3)];
        for (index, run) in recent.iter().enumerate() {
            let job = list(&self.data["settings"]["jobs"])
                .iter()
                .find(|j| j["id"] == run["jobId"]);
            runs = runs.child(
                row()
                    .flex_wrap()
                    .flex_none()
                    .when(index + 1 < recent.len(), |d| {
                        d.border_b_1().border_color(t.border)
                    })
                    .px_4()
                    .py_1()
                    .text_size(px(12.))
                    .child(icon("hard-drive", 15., t.accent_light))
                    .child(bold(
                        job.map(|j| text(&j["name"]))
                            .unwrap_or_else(|| "Deleted job".into()),
                    ))
                    .child(self.chip(
                        {
                            let mut label = text(&run["state"]);
                            if let Some(first) = label.get_mut(..1) {
                                first.make_ascii_uppercase();
                            }
                            label
                        },
                        false,
                    ))
                    .child(self.muted(time(&run["startedAt"], true))),
            );
        }
        page.child(self.drive_bay(cx))
            .child(
                row()
                    .flex_none()
                    .h((window.viewport_size().height * 0.16).clamp(px(112.), px(160.)))
                    .items_stretch()
                    .child(col().flex_1().min_w_0().child(self.graph()))
                    .child(col().flex_1().min_w_0().child(activity)),
            )
            .when_some(self.prerequisites(cx), |d, b| d.child(b))
            .child(
                row()
                    .items_stretch()
                    .flex_1()
                    .min_h(px(96.))
                    .child(storage)
                    .child(runs),
            )
            .into_any_element()
    }
}
