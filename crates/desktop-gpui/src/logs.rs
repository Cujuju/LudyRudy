mod timeline;
use super::*;
use crate::storage::controls::time;

const COMPACT_WIDTH: f32 = 750.;

#[derive(Clone, Copy)]
struct Level {
    key: &'static str,
    name: &'static str,
    icon: &'static str,
}
const LEVELS: [Level; 3] = [
    Level {
        key: "info",
        name: "Info",
        icon: "info",
    },
    Level {
        key: "warn",
        name: "Warning",
        icon: "circle-exclamation-point",
    },
    Level {
        key: "error",
        name: "Error",
        icon: "circle-x",
    },
];
impl Level {
    fn of(line: &Value) -> Self {
        LEVELS
            .into_iter()
            .find(|l| line["level"] == l.key)
            .unwrap_or(LEVELS[0])
    }
    fn color(self, t: Theme) -> Hsla {
        match self.key {
            "warn" => t.amber,
            "error" => t.red_light,
            _ => t.accent_text(),
        }
    }
}

fn entry(line: &Value) -> u64 {
    line["id"].as_u64().unwrap_or_default()
}
fn clear_through(lines: &Value) -> Option<u64> {
    list(lines).iter().map(entry).max()
}

#[test]
fn clear_view_includes_late_arrivals_sorted_by_timestamp() {
    let lines = json!([{"id":2,"ts":"2026-01-01T00:00:01Z"},{"id":3,"ts":"2026-01-01T00:00:00Z"}]);
    assert_eq!(clear_through(&lines), Some(3));
}

fn timestamp(ts: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(string(ts))
        .ok()
        .map(|t| t.to_utc())
}
fn format_clock(t: chrono::DateTime<chrono::Utc>) -> String {
    t.with_timezone(&chrono::Local)
        .format(crate::clock::time(true))
        .to_string()
}
fn clock(ts: &Value) -> String {
    timestamp(ts).map_or_else(|| "—".into(), format_clock)
}

/// Widths of the time, level and source columns.
fn columns(compact: bool) -> [gpui::DefiniteLength; 3] {
    if compact {
        [px(100.).into(), px(75.).into(), px(55.).into()]
    } else {
        [relative(0.16), relative(0.14), relative(0.14)]
    }
}

impl Desktop {
    fn log_level(&self, level: Level) -> Div {
        let color = level.color(self.theme);
        row()
            .text_size(px(12.))
            .line_height(px(18.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(color)
            .when(self.page_width() > COMPACT_WIDTH, |d| {
                d.child(icon(level.icon, 13., color))
            })
            .child(level.name)
    }

    fn log_line(&self, cells: [AnyElement; 4]) -> Div {
        let compact = self.page_width() <= COMPACT_WIDTH;
        let [time, level, source, message] = cells;
        let mut line = div()
            .flex()
            .flex_none()
            .gap_2()
            .px(px(if compact { 8. } else { 16. }))
            .py(px(6.))
            .border_1()
            .rounded(px(6.))
            .text_size(px(12.))
            .line_height(px(18.));
        for (cell, width) in [time, level, source].into_iter().zip(columns(compact)) {
            line = line.child(div().flex_none().w(width).child(cell));
        }
        line.child(div().flex_1().min_w_0().child(message))
    }

    fn log_header(&self, visible: &[&Value], cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let paused = self.paused.is_some();
        let copy = visible
            .iter()
            .map(|l| {
                ["ts", "level", "source", "message"]
                    .map(|k| string(&l[k]))
                    .join("\t")
            })
            .collect::<Vec<_>>()
            .join("\n");
        let any = !visible.is_empty();
        let (glyph, label) = if paused {
            ("play", "Resume")
        } else {
            ("pause", "Pause")
        };
        row()
            .flex_none()
            .flex_wrap()
            .gap_3()
            .child(title("Logs"))
            .child(
                self.chip(if paused { "Paused" } else { "Live" })
                    .when(!paused, |d| {
                        d.bg(t.green.opacity(GREEN_SUBTLE))
                            .border_color(t.green.opacity(GREEN_BORDER))
                            .text_color(t.green)
                    }),
            )
            .child(
                row()
                    .ml_auto()
                    .child(self.icon_button("pause", glyph, label, false, cx, |s, _| {
                        s.paused = if s.paused.is_some() {
                            None
                        } else {
                            Some(s.data["logs"].clone())
                        }
                    }))
                    .child(
                        self.button_when(
                            any,
                            "copy-logs",
                            "Copy visible",
                            false,
                            cx,
                            move |s, cx| {
                                cx.write_clipboard(
                                    gpui::ClipboardKind::Standard,
                                    gpui::ClipboardItem::new_string(copy.clone()),
                                );
                                s.view["logsCopied"] = json!(true);
                            },
                        )
                        .flex_row_reverse()
                        .child(icon("clipboard", 14., t.text)),
                    )
                    .child(
                        self.quiet_button("clear-logs", None, "Clear view", any, cx, |s, _| {
                            let lines = s.paused.as_ref().unwrap_or(&s.data["logs"]);
                            s.cleared = clear_through(lines);
                        }),
                    ),
            )
    }

    fn log_toolbar(&self, cx: &mut Context<Self>) -> Div {
        const SEARCH_WIDTH: f32 = 195.;
        let level = string(&self.view["level"]);
        let mut levels = self.segments();
        for (key, label) in [
            ("", "All"),
            ("info", "Info"),
            ("warn", "Warn"),
            ("error", "Error"),
        ] {
            levels = levels.child(self.segment(
                format!("log-{label}"),
                label,
                level == key,
                cx,
                move |s, _| s.view["level"] = json!(key),
            ));
        }
        row()
            .flex_none()
            .flex_wrap()
            .child(levels.mr_auto())
            .child(self.select(
                "log-source",
                "Source",
                string(&self.view["source"]),
                vec![
                    Choice::new("", "All sources"),
                    Choice::new("rclone", "rclone"),
                    Choice::new("app", "App"),
                ],
                cx,
                |s, value, _| s.view["source"] = json!(value),
            ))
            .child(div().flex().w(px(SEARCH_WIDTH)).child(self.field(
                "log-search",
                "Search logs",
                false,
                cx,
            )))
    }

    fn log_list(&self, visible: &[&Value], cx: &mut Context<Self>) -> Div {
        const MIN_HEIGHT: f32 = 140.;
        let t = self.theme;
        let selected = self.view["log-selected"].as_u64();
        let compact = self.page_width() <= COMPACT_WIDTH;
        let heading = self
            .log_line(["Time ↓", "Level", "Source", "Message"].map(|s| s.into_any_element()))
            .bg(t.sunken)
            .border_color(t.border)
            .text_color(t.secondary)
            .font_weight(FontWeight::SEMIBOLD);
        let lines = visible.iter().map(|l| {
            let id = entry(l);
            let level = Level::of(l);
            let (glyph, source) = if l["source"] == "app" {
                ("app-window", "App")
            } else {
                ("terminal", "rclone")
            };
            self.log_line([
                div()
                    .font_family(MONO)
                    .text_size(px(11.))
                    .text_color(t.secondary)
                    .child(clock(&l["ts"]))
                    .into_any_element(),
                self.log_level(level).into_any_element(),
                row()
                    .text_color(t.secondary)
                    .when(!compact, |d| d.child(icon(glyph, 14., t.secondary)))
                    .child(source)
                    .into_any_element(),
                div()
                    .child(string(&l["message"]).to_owned())
                    .into_any_element(),
            ])
            .id(("line", id as usize))
            .border_color(gpui::transparent_black())
            .map(|d| {
                if selected == Some(id) {
                    let color = level.color(t);
                    d.bg(color.opacity(0.1)).border_color(color.opacity(0.35))
                } else {
                    d.hover(|d| d.bg(t.input.opacity(NAV_HOVER_SHARE)))
                }
            })
            .on_click(cx.listener(move |s, _, _, cx| {
                s.view["log-selected"] = json!(id);
                cx.notify()
            }))
        });
        let empty = visible
            .is_empty()
            .then(|| self.secondary("No log entries in this view.").px_4().py_3());
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h(px(MIN_HEIGHT))
            .child(heading)
            .child(
                self.scroll(
                    div()
                        .id("log-lines")
                        .flex()
                        .flex_col()
                        .flex_1()
                        .min_h_0()
                        .children(lines)
                        .children(empty),
                )
                .handle(&self.log_scroll),
            )
    }

    pub(crate) fn logs(&self, cx: &mut Context<Self>) -> AnyElement {
        let t = self.theme;
        let level = string(&self.view["level"]);
        let source = string(&self.view["source"]);
        let query = self.value("log-search").to_lowercase();
        let visible = list(self.paused.as_ref().unwrap_or(&self.data["logs"]))
            .iter()
            .filter(|l| self.cleared.is_none_or(|id| entry(l) > id))
            .filter(|l| level.is_empty() || l["level"] == level)
            .filter(|l| source.is_empty() || l["source"] == source)
            .filter(|l| string(&l["message"]).to_lowercase().contains(&query))
            .collect::<Vec<_>>();
        let selected = self.view["log-selected"].as_u64();
        let count = visible.len();
        let summary = visible
            .iter()
            .find(|l| Some(entry(l)) == selected)
            .map(|l| format!(" · {}", time(&l["ts"], true)));
        let copied = (self.view["logsCopied"] == true).then(|| {
            row()
                .id("logs-copied")
                .role(Role::Status)
                .flex_none()
                .justify_between()
                .px_3()
                .py_2()
                .rounded(px(4.))
                .border_1()
                .bg(t.green.opacity(GREEN_SUBTLE))
                .border_color(t.green.opacity(GREEN_BORDER))
                .child("Visible logs copied.")
                .child(self.icon_sized(
                    "dismiss-copied",
                    "x",
                    14.,
                    "Dismiss message",
                    cx,
                    |s, _| s.view["logsCopied"] = Value::Null,
                ))
        });
        col()
            .size_full()
            .child(self.log_header(&visible, cx))
            .child(self.log_timeline(&visible, cx))
            .child(self.log_toolbar(cx))
            .children(copied)
            .child(self.log_list(&visible, cx))
            .child(
                row()
                    .flex_none()
                    .pt_2()
                    .border_t_1()
                    .border_color(t.border)
                    .text_size(px(11.))
                    .line_height(px(16.5))
                    .text_color(t.secondary)
                    .child(icon("clock", 14., t.secondary))
                    .child(format!(
                        "{count} {}{}",
                        if count == 1 { "entry" } else { "entries" },
                        summary.unwrap_or_default()
                    )),
            )
            .into_any_element()
    }
}
