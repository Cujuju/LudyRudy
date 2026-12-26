use super::*;
use crate::storage::controls::{bold, text};

fn clock(ts: &Value) -> String {
    chrono::DateTime::parse_from_rfc3339(string(ts))
        .map(|t| {
            t.with_timezone(&chrono::Local)
                .format(crate::clock::time(true))
                .to_string()
        })
        .unwrap_or_default()
}
impl Desktop {
    pub(crate) fn logs(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let level = string(&self.view["level"]);
        let source = string(&self.view["source"]);
        let query = self.value("log-search").to_lowercase();
        let lines = list(self.paused.as_ref().unwrap_or(&self.data["logs"]))
            .iter()
            .filter(|l| {
                self.cleared
                    .as_ref()
                    .is_none_or(|ts| string(&l["ts"]) > ts.as_str())
            })
            .filter(|l| source.is_empty() || l["source"] == source)
            .filter(|l| string(&l["message"]).to_lowercase().contains(&query))
            .collect::<Vec<_>>();
        let visible = lines
            .iter()
            .copied()
            .filter(|l| level.is_empty() || l["level"] == level)
            .collect::<Vec<_>>();
        let copy = visible
            .iter()
            .map(|l| {
                ["ts", "level", "source", "message"]
                    .map(|k| string(&l[k]))
                    .join("\t")
            })
            .collect::<Vec<_>>()
            .join("\n");
        let paused = self.paused.is_some();
        let heading = row()
            .child(bold("Logs").text_size(px(25.)))
            .child(
                self.muted(if paused { "Paused" } else { "Live" })
                    .text_color(if paused { t.amber } else { t.green })
                    .mr_auto(),
            )
            .child(self.button(
                "pause",
                if paused { "Resume" } else { "Pause" },
                false,
                cx,
                |s, _| {
                    s.paused = if s.paused.is_some() {
                        None
                    } else {
                        Some(s.data["logs"].clone())
                    }
                },
            ))
            .child(
                self.button("copy-logs", "Copy visible", false, cx, move |_, cx| {
                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(copy.clone()))
                }),
            )
            .child(self.button("clear-logs", "Clear view", false, cx, |s, _| {
                s.cleared = Some(text(&s.paused.as_ref().unwrap_or(&s.data["logs"])[0]["ts"]))
            }));
        let color = |l: &str| match l {
            "warn" => t.amber,
            "error" => t.red_light,
            _ => t.accent_light,
        };
        let mut timeline = self.card().p_4().gap_2().flex_none();
        let mut toolbar = row();
        let timestamp = |l: &Value| {
            chrono::DateTime::parse_from_rfc3339(string(&l["ts"]))
                .map(|d| d.timestamp_millis())
                .unwrap_or_default()
        };
        let first = lines.last().map(|l| timestamp(l)).unwrap_or_default();
        let last = lines.first().map(|l| timestamp(l)).unwrap_or_default();
        for (key, label) in [
            ("", "All"),
            ("info", "Info"),
            ("warn", "Warning"),
            ("error", "Error"),
        ] {
            toolbar = toolbar.child(self.button(
                format!("log-{label}"),
                label,
                level == key,
                cx,
                move |s, _| s.view["level"] = json!(key),
            ));
            if key.is_empty() {
                continue;
            }
            let entries = lines
                .iter()
                .filter(|l| l["level"] == key)
                .collect::<Vec<_>>();
            let mut lane = div().relative().flex_1().h_px().bg(t.border_strong);
            for (i, line) in entries.iter().enumerate() {
                let position = (timestamp(line) - first) as f32 / (last - first).max(1) as f32;
                let ts = line["ts"].clone();
                lane = lane.child(
                    div()
                        .id(format!("{key}-{i}"))
                        .absolute()
                        .left(relative(position))
                        .top(px(-5.))
                        .size(px(10.))
                        .rounded_full()
                        .bg(color(key))
                        .cursor_pointer()
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.view["log-selected"] = ts.clone();
                            s.view["level"] = json!(key);
                            cx.notify()
                        })),
                );
            }
            timeline = timeline.child(
                row()
                    .child(
                        div()
                            .w(px(108.))
                            .text_color(color(key))
                            .child(format!("{label}   {}", entries.len())),
                    )
                    .child(lane),
            );
        }
        for (key, label) in [("", "All sources"), ("app", "App"), ("rclone", "rclone")] {
            toolbar = toolbar.child(self.button(
                format!("source-{label}"),
                label,
                source == key,
                cx,
                move |s, _| s.view["source"] = json!(key),
            ));
        }
        let mut rows = self
            .card()
            .id("log-lines")
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .bg(t.sunken);
        let line = |time: String, level: String, source: String, message: String| {
            row()
                .px_3()
                .py_1()
                .border_b_1()
                .border_color(t.border)
                .child(div().w(px(100.)).child(time))
                .child(div().w(px(80.)).text_color(color(&level)).child(level))
                .child(div().w(px(80.)).child(source))
                .child(div().flex_1().child(message))
        };
        rows = rows.child(
            line(
                "Time ↓".into(),
                "Level".into(),
                "Source".into(),
                "Message".into(),
            )
            .bg(t.surface),
        );
        if visible.is_empty() {
            rows = rows.child(self.muted("No log entries in this view.").p_4());
        }
        for (i, l) in visible.into_iter().enumerate() {
            let ts = l["ts"].clone();
            rows = rows.child(
                line(
                    clock(&ts),
                    text(&l["level"]),
                    text(&l["source"]),
                    text(&l["message"]),
                )
                .id(("line", i))
                .when(ts == self.view["log-selected"], |d| {
                    d.bg(t.accent.opacity(0.14))
                })
                .on_click(cx.listener(move |s, _, _, cx| {
                    s.view["log-selected"] = ts.clone();
                    cx.notify()
                })),
            );
        }
        col()
            .size_full()
            .child(heading)
            .child(timeline)
            .child(
                toolbar
                    .flex_wrap()
                    .child(self.field("log-search", "Search logs", false, cx)),
            )
            .child(rows)
            .into_any_element()
    }
}
