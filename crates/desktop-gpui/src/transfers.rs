use super::*;
use crate::storage::controls::*;
mod history;
mod jobs;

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
        Some(point) => format!("{path} · Current mount {point}"),
        None => path.to_owned(),
    }
}
impl Desktop {
    fn bandwidth(&self, cx: &mut Context<Self>) -> Div {
        let stats = &self.data["stats"];
        let selected = preset(stats);
        let mut controls = row()
            .flex_wrap()
            .child(icon("gauge", 17., self.theme.secondary))
            .child(bold("Bandwidth limit"));
        if selected.is_none() {
            controls = controls.child(
                self.muted(
                    stats["bwLimit"]
                        .as_str()
                        .unwrap_or("Unavailable")
                        .to_owned(),
                ),
            );
        }
        let mut presets = self.segments();
        for (value, _) in PRESETS {
            presets = presets.child(self.segment(
                format!("rate-{value}"),
                value,
                selected == Some(value),
                cx,
                move |s, cx| {
                    if !s.data["stats"].is_null() && !s.pending.contains("bandwidthLimit") {
                        s.invoke("bandwidthLimit", json!([value]), cx);
                    }
                },
            ));
        }
        controls
            .child(presets)
            .child(self.button("custom", "Custom", false, cx, move |s, _| {
                if !s.data["stats"].is_null() {
                    let rate = if selected == Some("off") {
                        ""
                    } else {
                        string(&s.data["stats"]["bwLimit"])
                    };
                    s.edit_panel("bandwidthLimit", json!({"rate":rate}));
                }
            }))
    }
    pub(crate) fn bandwidth_editor(&self, cx: &mut Context<Self>) -> AnyElement {
        self.editor(
            "Custom bandwidth limit",
            col()
                .child(self.field("rate", "10M", false, cx))
                .child(self.muted("For example, 10M limits transfers to 10 MiB/s.")),
            "Apply limit",
            cx,
            |s, cx| {
                let value = s.value("rate").trim();
                if !value.is_empty() {
                    s.invoke("bandwidthLimit", json!([value]), cx);
                }
            },
        )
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
                .child(bold("Active transfers").text_size(px(15.)))
                .child(self.muted(format!("{} active · {errors} errors", active.len()))),
        );
        if active.is_empty() {
            card = card.child(self.muted("No active transfers.").p_4());
        }
        for item in active {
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
                            .child(bold(text(&item["name"])).truncate())
                            .child(format!("{}/s", size(&item["speed"]))),
                    )
                    .child(self.bar(
                        item["bytes"].as_f64().unwrap_or_default(),
                        item["size"].as_f64().unwrap_or_default(),
                    ))
                    .child(
                        row()
                            .justify_between()
                            .child(self.muted(format!(
                                "{} of {}",
                                size(&item["bytes"]),
                                size(&item["size"])
                            )))
                            .child(self.muted(format!(
                                "ETA {}",
                                duration(item["eta"].as_f64().map(|v| v as i64))
                            ))),
                    ),
            );
        }
        card
    }
    pub(crate) fn transfers(&self, cx: &mut Context<Self>) -> AnyElement {
        let jobs = self.view["jobHistory"] == true;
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
                            .child(self.segment(
                                "transfers",
                                "Completed transfers",
                                !jobs,
                                cx,
                                |s, _| s.view["jobHistory"] = json!(false),
                            ))
                            .child(self.segment(
                                "job-runs",
                                "Recent job runs",
                                jobs,
                                cx,
                                |s, _| s.view["jobHistory"] = json!(true),
                            )),
                    )
                    .child(self.command("reset", "Reset stats", "resetStats", json!([]), cx)),
            )
            .child(self.history(jobs, cx));
        row()
            .id("transfers-page")
            .size_full()
            .gap_3()
            .items_start()
            .overflow_y_scroll()
            .when(self.stack_inspector(), |d| d.flex_col())
            .child(main.when(self.stack_inspector(), |d| d.flex_none().w_full()))
            .child(
                self.saved_jobs(cx)
                    .when(self.stack_inspector(), |d| d.w_full()),
            )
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
