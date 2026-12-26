use super::*;
use crate::storage::controls::*;
mod bandwidth;
mod history;
mod jobs;

const MONO: &str = if cfg!(windows) {
    "Consolas"
} else if cfg!(target_os = "macos") {
    "SF Mono"
} else {
    "Liberation Mono"
};
const STACK_AT: f32 = 900.;
const MIB: i64 = 1024 * 1024;
const PRESETS: [(&str, i64); 4] = [
    ("off", -1),
    ("5M", 5 * MIB),
    ("25M", 25 * MIB),
    ("100M", 100 * MIB),
];

fn preset(stats: &Value) -> Option<&'static str> {
    let rates = (stats["bwLimitTx"].as_i64(), stats["bwLimitRx"].as_i64());
    PRESETS.into_iter().find_map(|(label, rate)| {
        let matches = match rates {
            (Some(tx), Some(rx)) => tx == rate && rx == rate,
            _ => {
                stats["bwLimit"] == label
                    || label != "off" && stats["bwLimit"] == format!("{label}i")
            }
        };
        matches.then_some(label)
    })
}
fn duration(seconds: Option<i64>) -> String {
    const MINUTE: i64 = 60;
    const HOUR: i64 = 60 * MINUTE;
    match seconds {
        Some(t) if t >= HOUR => format!("{}h {}m", t / HOUR, t / MINUTE % 60),
        Some(t) if t >= MINUTE => format!("{}m {}s", t / MINUTE, t % MINUTE),
        Some(t) if t >= 0 => format!("{t}s"),
        _ => "—".into(),
    }
}
fn elapsed(item: &Value) -> String {
    let stamp = |key: &str| chrono::DateTime::parse_from_rfc3339(string(&item[key])).ok();
    duration(
        stamp("completedAt")
            .zip(stamp("startedAt"))
            .map(|(end, start)| (end - start).num_seconds()),
    )
}
fn location(v: &Value) -> String {
    let path = v["display"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("Unrecorded");
    match v["currentMount"].as_str() {
        Some(point) if !point.is_empty() => format!("{path} · Current mount {point}"),
        _ => path.to_owned(),
    }
}
impl Desktop {
    fn transfer_chip(&self, label: impl Into<SharedString>) -> Div {
        let t = self.theme;
        self.muted(label)
            .text_size(px(11.))
            .line_height(px(16.5))
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .rounded_sm()
            .px_2()
            .py(px(2.))
            .flex_none()
    }

    fn unavailable_action(&self, label: &'static str) -> Div {
        let t = self.theme;
        row()
            .justify_center()
            .h(px(32.))
            .px_2()
            .border_1()
            .border_color(t.border)
            .rounded_md()
            .bg(t.input)
            .text_color(t.disabled)
            .child(label)
    }

    fn bandwidth(&self, cx: &mut Context<Self>) -> Div {
        let stats = &self.data["stats"];
        let disabled = stats.is_null() || self.pending.contains("bandwidthLimit");
        let selected = preset(stats);
        let mut controls = row()
            .flex_wrap()
            .child(icon("gauge", 17., self.theme.text))
            .child(bold("Bandwidth limit").font_weight(FontWeight::BOLD));
        if selected.is_none() {
            controls = controls.child(
                self.transfer_chip(
                    stats["bwLimit"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Unavailable")
                        .to_owned(),
                ),
            );
        }
        let mut presets = self
            .segments()
            .id("presets")
            .role(Role::Group)
            .aria_label("Bandwidth presets");
        for (value, _) in PRESETS {
            let label = if value == "off" { "Off" } else { value };
            if disabled {
                presets = presets.child(
                    self.unavailable_action(label)
                        .h(px(26.))
                        .bg(self.theme.sunken)
                        .border_0(),
                );
                continue;
            }
            presets = presets.child(
                self.segment(
                    format!("rate-{value}"),
                    label,
                    selected == Some(value),
                    cx,
                    move |s, cx| {
                        if !s.data["stats"].is_null() && !s.pending.contains("bandwidthLimit") {
                            s.invoke("bandwidthLimit", json!([value]), cx);
                        }
                    },
                )
                .aria_toggled((selected == Some(value)).into()),
            );
        }
        let mut custom = div().relative().flex_none();
        if disabled {
            custom = custom.child(self.unavailable_action("Custom"));
        } else {
            custom = custom.child(
                self.button("custom", "Custom", false, cx, move |s, _| {
                    if !s.data["stats"].is_null() {
                        let rate = if selected == Some("off") {
                            ""
                        } else {
                            string(&s.data["stats"]["bwLimit"])
                        };
                        s.edit_panel("bandwidthLimit", json!({"rate":rate}));
                    }
                })
                .aria_expanded(self.panel == Some("bandwidthLimit")),
            );
        }
        if self.panel == Some("bandwidthLimit") {
            custom = custom.child(self.bandwidth_editor(disabled, cx));
        }
        controls.child(presets).child(custom)
    }
    fn active_transfers(&self) -> Div {
        let stats = &self.data["stats"];
        let active = list(&stats["transferring"]);
        let errors = stats["errors"]
            .as_u64()
            .map_or("—".to_owned(), |n| n.to_string());
        let mut card = self.card().flex_none().gap_0().child(
            row()
                .h(px(48.))
                .px_4()
                .justify_between()
                .child(
                    bold("Active transfers")
                        .font_weight(FontWeight::BOLD)
                        .text_size(px(15.)),
                )
                .child(self.transfer_chip(format!("{} active · {errors} errors", active.len()))),
        );
        if active.is_empty() {
            card = card.child(self.muted("No active transfers.").p_4());
        }
        for (index, item) in active.iter().enumerate() {
            card = card.child(
                col()
                    .px_4()
                    .py_3()
                    .gap_2()
                    .border_t_1()
                    .border_color(self.theme.border)
                    .child(
                        row()
                            .justify_between()
                            .child(bold(text(&item["name"])).font_family(MONO).truncate())
                            .child(if item["speed"].as_f64().is_some_and(|n| n >= 0.) {
                                format!("{}/s", size(&item["speed"]))
                            } else {
                                "—".to_owned()
                            }),
                    )
                    .child(self.bar(
                        ("progress", index),
                        text(&item["name"]),
                        item["bytes"].as_f64().unwrap_or_default(),
                        item["size"].as_f64().unwrap_or_default(),
                    ))
                    .child(
                        row()
                            .justify_between()
                            .text_color(self.theme.secondary)
                            .child(format!(
                                "{} of {}",
                                size(&item["bytes"]),
                                size(&item["size"])
                            ))
                            .child(format!(
                                "ETA {}",
                                duration(item["eta"].as_f64().map(|v| v.floor() as i64))
                            )),
                    ),
            );
        }
        card
    }
    pub(crate) fn transfers(&self, cx: &mut Context<Self>) -> AnyElement {
        let jobs = self.view["jobHistory"] == true;
        let stacked = self.page_width() <= STACK_AT;
        let reset = if self.data["stats"].is_null() || self.pending.contains("resetStats") {
            self.unavailable_action("Reset stats")
                .bg(gpui::transparent_black())
                .border_0()
                .into_any_element()
        } else {
            self.button("reset", "", false, cx, |s, cx| {
                s.invoke("resetStats", json!([]), cx)
            })
            .aria_label("Reset stats")
            .bg(gpui::transparent_black())
            .border_color(gpui::transparent_black())
            .text_color(self.theme.secondary)
            .child(icon("rotate-ccw", 14., self.theme.accent_light))
            .child("Reset stats")
            .into_any_element()
        };
        let main = col()
            .flex_1()
            .min_w_0()
            .child(
                row()
                    .flex_wrap()
                    .justify_between()
                    .child(title("Transfers"))
                    .child(self.bandwidth(cx)),
            )
            .child(self.graph())
            .child(self.active_transfers())
            .child(
                row()
                    .justify_between()
                    .child(
                        self.segments()
                            .id("history-mode")
                            .role(Role::Group)
                            .aria_label("Transfer history")
                            .child(
                                self.segment(
                                    "transfers",
                                    "Completed transfers",
                                    !jobs,
                                    cx,
                                    |s, _| s.view["jobHistory"] = json!(false),
                                )
                                .aria_toggled((!jobs).into()),
                            )
                            .child(
                                self.segment("job-runs", "Recent job runs", jobs, cx, |s, _| {
                                    s.view["jobHistory"] = json!(true)
                                })
                                .aria_toggled(jobs.into()),
                            ),
                    )
                    .child(reset),
            )
            .child(self.history(jobs, cx));
        row()
            .id("transfers-page")
            .size_full()
            .gap_3()
            .items_start()
            .overflow_y_scroll()
            .when(stacked, |d| d.flex_col())
            .child(main.when(stacked, |d| d.flex_none().w_full()))
            .child(self.saved_jobs(stacked, cx).when(stacked, |d| d.w_full()))
            .into_any_element()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn asymmetric_bandwidth_is_custom() {
        assert_eq!(
            preset(&json!({"bwLimit":"5M","bwLimitTx":5*MIB,"bwLimitRx":25*MIB})),
            None
        );
        assert_eq!(preset(&json!({"bwLimit":"5Mi"})), Some("5M"));
    }
}
