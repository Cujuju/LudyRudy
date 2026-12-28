use super::*;
use crate::storage::controls::{INSPECTOR_WIDTH, size};
use chrono::Utc;

const HISTORY_SECONDS: i64 = 60;
const CHART_CLOCK: &str = "chart-clock";
// CSS radial-gradient(ellipse at bottom right, ..., transparent 80%) uses the farthest corner.
const GLOW_RADIUS: f32 = 0.8 * std::f32::consts::SQRT_2;

fn record(history: &mut VecDeque<(i64, f64)>, previous: &Value, next: &Value, now: i64) {
    if next["daemon"]["sessionId"] != previous["daemon"]["sessionId"]
        || next["stats"]["bytes"].as_u64().unwrap_or_default()
            < previous["stats"]["bytes"].as_u64().unwrap_or_default()
    {
        history.clear();
    }
    if next["daemon"]["state"] != "running" || !next["stale"]["stats"].is_null() {
        history.clear();
        return;
    }
    let Some(speed) = next["stats"]["speed"].as_f64() else {
        history.clear();
        return;
    };
    history.retain(|(at, _)| (now - HISTORY_SECONDS..now).contains(at));
    history.push_back((now, speed));
}

pub(super) fn speed(value: &Value) -> String {
    let label = size(value);
    if label == "—" {
        label
    } else {
        format!("{label}/s")
    }
}

fn samples(history: &VecDeque<(i64, f64)>, end: i64) -> Vec<(f32, f32)> {
    let visible = history.iter().filter_map(|(at, rate)| {
        let elapsed = end - at;
        (0..=HISTORY_SECONDS)
            .contains(&elapsed)
            .then_some((1. - elapsed as f32 / HISTORY_SECONDS as f32, *rate))
    });
    let peak = visible.clone().fold(1f64, |peak, (_, rate)| peak.max(rate));
    visible
        .map(|(x, rate)| (x, 0.96 - (rate / peak) as f32 * 0.88))
        .collect()
}

impl Desktop {
    pub(crate) fn record_speed(&mut self, next: &Value) {
        record(&mut self.speeds, &self.data, next, Utc::now().timestamp());
    }

    pub(crate) fn sync_chart_clock(&mut self, cx: &mut Context<Self>) {
        let now = Utc::now();
        if !matches!(self.page, "Dashboard" | "Transfers")
            || !self
                .speeds
                .iter()
                .any(|(at, rate)| *rate > 0. && *at >= now.timestamp() - HISTORY_SECONDS)
        {
            self.tasks.remove(CHART_CLOCK);
            return;
        }
        self.tasks.entry(CHART_CLOCK).or_insert_with(|| {
            let delay =
                Duration::from_secs(1) - Duration::from_nanos(now.timestamp_subsec_nanos().into());
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(delay).await;
                let _ = this.update(cx, |s, cx| {
                    s.tasks.remove(CHART_CLOCK);
                    cx.notify();
                });
            })
        });
    }

    fn speed_chart(&self) -> Div {
        let t = self.theme;
        let plot = samples(&self.speeds, Utc::now().timestamp());
        let last = plot.last().copied();
        let chart = gpui::canvas(
            |_, _, _| (),
            move |bounds, _, window, _| {
                use gpui::{PathBuilder, linear_color_stop, linear_gradient, point};
                let width = bounds.size.width;
                let height = bounds.size.height;
                if width <= px(0.) || height <= px(0.) {
                    return;
                }
                let at = |x, y| bounds.origin + point(width * x, height * y);
                let scale = window.scale_factor();
                // Snap horizontal dashed grid lines to exact device pixel centers at 1px stroke
                // so they keep crisp contrast on both compact Dashboard and taller Transfers cards.
                let mut grid = PathBuilder::stroke(px(1.))
                    .dash_array(&[width * (4. / 600.), width * (6. / 600.)]);
                for y in [0.10, 0.52, 0.96] {
                    let py =
                        ((f32::from(bounds.origin.y + height * y) * scale).round() + 0.5) / scale;
                    grid.move_to(point(bounds.origin.x, px(py)));
                    grid.line_to(point(bounds.origin.x + width, px(py)));
                }
                if let Ok(path) = grid.build() {
                    window.paint_path(path, t.border_strong);
                }
                if let [first, .., last] = plot.as_slice() {
                    let mut area = PathBuilder::fill();
                    let mut line = PathBuilder::stroke(px(2.));
                    area.move_to(at(first.0, 1.));
                    area.line_to(at(first.0, first.1));
                    line.move_to(at(first.0, first.1));
                    for &(x, y) in &plot[1..] {
                        area.line_to(at(x, y));
                        line.line_to(at(x, y));
                    }
                    area.line_to(at(last.0, 1.));
                    area.close();
                    if let Ok(path) = area.build() {
                        window.paint_path(
                            path,
                            linear_gradient(
                                180.,
                                linear_color_stop(t.accent_light.opacity(0.42), 0.),
                                linear_color_stop(t.accent_light.opacity(0.), 1.),
                            ),
                        );
                    }
                    if let Ok(path) = line.build() {
                        window.paint_path(path, t.accent_light);
                    }
                }
            },
        );
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .child(chart.absolute().inset_0().size_full())
            .when_some(last, |d, (x, y)| {
                d.child(
                    div()
                        .absolute()
                        .left(relative(x))
                        .top(relative(y))
                        .mt(px(-4.))
                        .ml(px(-4.))
                        .size(px(8.))
                        .rounded_full()
                        .bg(t.accent_light)
                        .shadow(vec![
                            gpui::BoxShadow::new(px(0.), px(0.), t.accent.opacity(0.14))
                                .spread_radius(px(4.)),
                        ]),
                )
            })
    }

    pub(crate) fn graph(&self) -> AnyElement {
        let t = self.theme;
        let stats = &self.data["stats"];
        let (glow_w, glow_h) = if self.page == "Dashboard" {
            ((self.page_width() / 2.).round().max(320.), 136.)
        } else {
            (
                (self.page_width() - INSPECTOR_WIDTH).round().max(320.),
                152.,
            )
        };
        let glow = art(
            format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="{glow_w}" height="{glow_h}"><defs><radialGradient id="glow" cx="100%" cy="100%" r="{GLOW_RADIUS}"><stop stop-color="{}" stop-opacity=".14"/><stop offset="1" stop-color="{}" stop-opacity="0"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#glow)"/></svg>"##,
                hex(t.accent),
                hex(t.accent)
            ),
            glow_w,
            glow_h,
            self.scale,
        );
        let card = self
            .card()
            .relative()
            .bg(t.sunken)
            .overflow_hidden()
            .flex_1()
            .min_w_0()
            .text_size(px(12.))
            .line_height(px(18.))
            .child(
                glow.absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(gpui::ObjectFit::Fill),
            );
        let label = row()
            .child(icon("activity", 16., t.secondary))
            .child(self.muted("Transfer speed"));
        let total = self.muted(format!("{} transferred", size(&stats["bytes"])));
        let period = self
            .muted("Last 60 seconds")
            .text_size(px(11.))
            .line_height(px(16.5))
            .ml_auto();
        let rate = display_text(
            "current-speed",
            speed(&stats["speed"]),
            self.page == "Dashboard",
        );
        if self.page == "Dashboard" {
            card.px_4()
                .py_2()
                .gap_1()
                .child(
                    row()
                        .child(label.flex_wrap().child(self.muted(format!(
                            "· Cap {}",
                            stats["bwLimit"].as_str().unwrap_or("off")
                        ))))
                        .child(rate.ml_auto()),
                )
                .child(self.speed_chart())
                .child(row().child(total).child(period))
                .into_any_element()
        } else {
            card.flex_none()
                .p_5()
                .gap_2()
                .child(
                    row()
                        .h(px(86.))
                        .items_stretch()
                        .gap_5()
                        .child(col().justify_around().child(label).child(rate))
                        .child(self.speed_chart()),
                )
                .child(row().gap_5().child(total).child(period.ml_0()))
                .into_any_element()
        }
    }
}

#[test]
fn history_replaces_each_second_and_discards_invalid_runs() {
    let mut history = VecDeque::new();
    let stats =
        json!({"daemon":{"state":"running","sessionId":"one"},"stats":{"bytes":42,"speed":8}});
    let mut next = stats.clone();
    next["stats"]["speed"] = json!(10);
    record(&mut history, &Value::Null, &stats, 0);
    record(&mut history, &stats, &next, 0);
    assert_eq!(history, [(0, 10.)]);
    record(&mut history, &next, &stats, HISTORY_SECONDS);
    record(&mut history, &stats, &stats, HISTORY_SECONDS + 1);
    assert_eq!(history, [(HISTORY_SECONDS, 8.), (HISTORY_SECONDS + 1, 8.)]);
    for (key, field, value) in [
        ("daemon", "sessionId", json!("two")),
        ("stats", "bytes", json!(0)),
        ("daemon", "state", json!("stopped")),
        ("stale", "stats", json!("unavailable")),
    ] {
        let mut changed = stats.clone();
        changed[key][field] = value;
        record(&mut history, &stats, &stats, 100);
        record(&mut history, &stats, &changed, 101);
        if matches!(field, "sessionId" | "bytes") {
            assert_eq!(history, [(101, 8.)]);
        } else {
            assert!(history.is_empty());
        }
    }
}

#[gpui::test]
fn chart_clock_only_runs_for_visible_activity(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        let now = Utc::now().timestamp();
        for (page, at, rate, running) in [
            ("Dashboard", now, 0., false),
            ("Dashboard", now, 1., true),
            ("Browser", now, 1., false),
            ("Transfers", now, 1., true),
            ("Transfers", now - HISTORY_SECONDS - 1, 1., false),
        ] {
            s.page = page;
            s.speeds = VecDeque::from([(at, rate)]);
            s.sync_chart_clock(cx);
            assert_eq!(s.tasks.contains_key(CHART_CLOCK), running);
        }
    });
}

#[test]
fn plot_expires_disconnected_samples_and_scales_visible_peak() {
    let now = HISTORY_SECONDS + 1;
    let history = VecDeque::from([
        (now - HISTORY_SECONDS - 1, 500.),
        (now - HISTORY_SECONDS, 4.),
        (now - 30, 8.),
    ]);
    let visible = samples(&history, now);
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[0].0, 0.);
    assert_eq!(visible[1].0, 0.5);
    assert!((visible[1].1 - 0.08).abs() < f32::EPSILON);
    assert!(samples(&history, now + HISTORY_SECONDS).is_empty());
}
