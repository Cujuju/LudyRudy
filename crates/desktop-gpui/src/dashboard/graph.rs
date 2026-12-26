use super::*;
use crate::storage::controls::size;
use std::time::Instant;

const HISTORY: Duration = Duration::from_secs(60);

pub(super) fn speed(value: &Value) -> String {
    let label = size(value);
    if label == "—" {
        label
    } else {
        format!("{label}/s")
    }
}

fn samples(history: &VecDeque<(Instant, f64)>, end: Instant) -> Vec<(f32, f32)> {
    let visible = history.iter().filter_map(|(at, rate)| {
        let elapsed = end.checked_duration_since(*at)?;
        (elapsed <= HISTORY).then_some((1. - elapsed.as_secs_f32() / HISTORY.as_secs_f32(), *rate))
    });
    let peak = visible.clone().fold(1f64, |peak, (_, rate)| peak.max(rate));
    visible
        .map(|(x, rate)| (x, 0.96 - (rate / peak) as f32 * 0.88))
        .collect()
}

impl Desktop {
    fn speed_chart(&self) -> Div {
        let t = self.theme;
        let now = Instant::now();
        let end = self
            .speeds
            .back()
            .map(|(at, _)| *at + Duration::from_secs(now.saturating_duration_since(*at).as_secs()))
            .unwrap_or(now);
        let plot = samples(&self.speeds, end);
        let accent = hex(t.accent_light);
        let mut line = String::new();
        if let [first, .., last] = plot.as_slice() {
            let points = plot
                .iter()
                .map(|(x, y)| format!("{:.1},{:.1}", 600. * x, 100. * y))
                .collect::<Vec<_>>()
                .join(" ");
            line = format!(
                r##"<defs><linearGradient id="fill" x2="0" y2="1"><stop stop-color="{accent}" stop-opacity=".42"/><stop offset="1" stop-color="{accent}" stop-opacity="0"/></linearGradient></defs>
              <polygon points="{:.1},100 {points} {:.1},100" fill="url(#fill)"/>
              <polyline points="{points}" stroke="{accent}" stroke-width="2" fill="none"/>"##,
                first.0 * 600.,
                last.0 * 600.
            );
        }
        let svg = art(format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="100" viewBox="0 0 600 100" preserveAspectRatio="none"><path d="M0 10H600 M0 52H600 M0 96H600" stroke="{}" stroke-dasharray="4 6"/>{line}</svg>"#,
            hex(t.border_strong)
        ));
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .child(
                svg.absolute()
                    .inset_0()
                    .size_full()
                    .object_fit(gpui::ObjectFit::Fill),
            )
            .when_some(plot.last(), |d, &(x, y)| {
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
        let glow = art(format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="160"><defs><radialGradient id="glow" cx="100%" cy="100%" r="80%"><stop stop-color="{}" stop-opacity=".14"/><stop offset="1" stop-color="{}" stop-opacity="0"/></radialGradient></defs><rect width="600" height="160" fill="url(#glow)"/></svg>"##,
            hex(t.accent),
            hex(t.accent)
        ));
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
        let rate = bold(speed(&stats["speed"])).font_weight(FontWeight::BOLD);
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
                        .child(rate.ml_auto().text_size(px(15.)).line_height(px(22.5))),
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
                        .child(
                            col()
                                .justify_around()
                                .child(label)
                                .child(rate.text_size(px(25.)).line_height(px(37.5))),
                        )
                        .child(self.speed_chart()),
                )
                .child(row().gap_5().child(total).child(period.ml_0()))
                .into_any_element()
        }
    }
}

#[test]
fn plot_expires_disconnected_samples_and_scales_visible_peak() {
    let now = Instant::now();
    let history = VecDeque::from([
        (now - HISTORY - Duration::from_secs(1), 500.),
        (now - HISTORY, 4.),
        (now - Duration::from_secs(30), 8.),
    ]);
    let visible = samples(&history, now);
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[0].0, 0.);
    assert_eq!(visible[1].0, 0.5);
    assert!((visible[1].1 - 0.08).abs() < f32::EPSILON);
    assert!(samples(&history, now + HISTORY).is_empty());
}
