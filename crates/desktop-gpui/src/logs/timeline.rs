//! Event timeline above the log list, matching the renderer's logTimeline.ts and `.log-timeline`.
use super::*;

// Marker positions snap to this many slots, and close events share a marker.
const INTERVALS: f64 = 24.;
const MINIMUM_SPAN_MS: i64 = 2_000;
const LABEL_WIDTH: f32 = 112.;
const LABEL_GAP: f32 = 24.;
const TRACK_HEIGHT: f32 = 26.;
const GRID_LINES: usize = 5;
const MARKER_TARGET: f32 = 24.;
// --spacing-4 and --spacing-6.
const PAD_LEFT: f32 = 16.;
const PAD_RIGHT: f32 = 24.;

struct Marker {
    position: f32,
    /// Indexes into the visible lines, newest first.
    entries: Vec<usize>,
}
struct Timeline {
    lanes: [Vec<Marker>; 3],
    ticks: Vec<i64>,
}

fn timeline(lines: &[&Value]) -> Timeline {
    let dated: Vec<_> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| Some((i, *line, timestamp(&line["ts"])?.timestamp_millis())))
        .collect();
    let Some(end) = dated.iter().map(|(_, _, time)| *time).max() else {
        return Timeline {
            lanes: Default::default(),
            ticks: Vec::new(),
        };
    };
    let first = dated.iter().map(|(_, _, time)| *time).min().unwrap_or(end);
    let start = first.min(end - MINIMUM_SPAN_MS);
    let lanes = LEVELS.map(|level| {
        let mut slots = std::collections::BTreeMap::<u32, Vec<usize>>::new();
        for (i, line, time) in &dated {
            if line["level"] == level.key {
                let share = (time - start) as f64 / (end - start) as f64;
                slots
                    .entry((share * INTERVALS).round() as u32)
                    .or_default()
                    .push(*i);
            }
        }
        slots
            .into_iter()
            .map(|(slot, entries)| Marker {
                position: slot as f32 / INTERVALS as f32,
                entries,
            })
            .collect()
    });
    Timeline {
        lanes,
        ticks: vec![start, start + (end - start) / 2, end],
    }
}

/// The entry a marker opens. Pressing it again moves to its next entry.
fn next_entry(entries: &[u64], selected: Option<u64>) -> u64 {
    entries
        .iter()
        .position(|id| Some(*id) == selected)
        .map_or(entries[0], |i| entries[(i + 1) % entries.len()])
}

impl Desktop {
    /// A dot, diamond or square with a sunken halo. `ring` draws only the selection outline.
    fn marker(&self, level: Level, cluster: bool, ring: bool) -> Img {
        const RADIUS: f32 = 3.;
        const HALO: f32 = 2.;
        // A 2px outline at a 3px offset.
        const RING: f32 = 4.;
        let size = if cluster { 13. } else { 9. };
        let color = hex(level.color(self.theme));
        let radius = if level.key == "info" {
            size / 2.
        } else {
            RADIUS
        };
        let turn = if level.key == "warn" { 45 } else { 0 };
        let shape = |grow: f32, paint: String| {
            let side = size + 2. * grow;
            let at = (MARKER_TARGET + 4. - side) / 2.;
            let radius = radius + grow;
            format!(
                r#"<rect x="{at}" y="{at}" width="{side}" height="{side}" rx="{radius}" {paint}/>"#
            )
        };
        let body = if ring {
            shape(
                RING,
                format!(r#"fill="none" stroke="{color}" stroke-width="2""#),
            )
        } else {
            let halo = hex(self.theme.sunken);
            shape(HALO, format!(r#"fill="{halo}""#)) + &shape(0., format!(r#"fill="{color}""#))
        };
        let side = MARKER_TARGET + 4.;
        let center = side / 2.;
        art(
            format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="{side}" height="{side}" viewBox="0 0 {side} {side}"><g transform="rotate({turn} {center} {center})">{body}</g></svg>"#
            ),
            side,
            side,
            self.scale,
        )
        .w(px(side))
        .h(px(side))
        .absolute()
        .top(px(-3.))
        .left(px(-3.))
    }

    fn lane(
        &self,
        level: Level,
        markers: Vec<Marker>,
        lines: &[&Value],
        cx: &mut Context<Self>,
    ) -> Div {
        let t = self.theme;
        let color = level.color(t);
        let selected = self.view["log-selected"].as_u64();
        let track_width = self.page_width() - 2. - PAD_LEFT - PAD_RIGHT - LABEL_WIDTH - LABEL_GAP;
        let target = MARKER_TARGET.min(track_width / INTERVALS as f32);
        let count = lines.iter().filter(|l| l["level"] == level.key).count();
        let mut track = div()
            .relative()
            .flex_1()
            .h(px(TRACK_HEIGHT))
            .children((0..GRID_LINES).map(|i| {
                div()
                    .absolute()
                    .left(relative(i as f32 / GRID_LINES as f32))
                    .top_0()
                    .bottom_0()
                    .w_px()
                    .bg(t.border)
            }))
            .child(
                div()
                    .absolute()
                    .top(px(TRACK_HEIGHT / 2.))
                    .w_full()
                    .h_px()
                    .bg(color.opacity(0.45)),
            );
        for marker in markers {
            let entries: Vec<_> = marker.entries.iter().map(|i| entry(lines[*i])).collect();
            let rows: Vec<_> = marker.entries.clone();
            let cluster = entries.len() > 1;
            let current = selected.is_some_and(|id| entries.contains(&id));
            // The oldest entry keeps the marker's identity, and its focus, as new lines arrive.
            let id = format!("marker-{}-{}", level.key, entries[entries.len() - 1]);
            let label = format!("Jump to {} event", level.key);
            let tip = format!(
                "{} · {} · {} event(s)",
                level.name,
                clock(&lines[rows[0]]["ts"]),
                entries.len()
            );
            let group = SharedString::from(id.clone());
            let button = self
                .pressable(
                    id,
                    label.into(),
                    t.focus_ring_on(t.sunken),
                    cx,
                    move |s, _| {
                        let next = next_entry(&entries, s.view["log-selected"].as_u64());
                        s.view["log-selected"] = json!(next);
                        if let Some(at) = entries.iter().position(|id| *id == next) {
                            s.log_scroll.scroll_to_item(rows[at]);
                        }
                    },
                )
                .group(group.clone())
                .aria_toggled(current.into())
                .tooltip(move |_, cx| cx.new(|_| crate::frame::Tip(tip.clone(), t)).into())
                .relative()
                .border_color(gpui::transparent_black())
                .w(px(target))
                .h(px(MARKER_TARGET))
                .child(
                    self.marker(level, cluster, false)
                        .left(px((target - MARKER_TARGET) / 2. - 3.)),
                )
                .child(
                    div()
                        .absolute()
                        .inset_0()
                        .when(!current, |d| {
                            d.invisible().group_hover(group, |d| d.visible())
                        })
                        .child(
                            self.marker(level, cluster, true)
                                .top(px(-2.))
                                .left(px((target - MARKER_TARGET) / 2. - 2.)),
                        ),
                );
            // A zero-width anchor centers the button on its position.
            track = track.child(
                div()
                    .absolute()
                    .left(relative(marker.position))
                    .top(px((TRACK_HEIGHT - MARKER_TARGET) / 2.))
                    .w_0()
                    .flex()
                    .justify_center()
                    .child(button),
            );
        }
        div()
            .flex()
            .items_center()
            .gap(px(LABEL_GAP))
            .child(
                self.log_level(level).w(px(LABEL_WIDTH)).flex_none().child(
                    div()
                        .ml_auto()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.secondary)
                        .child(count.to_string()),
                ),
            )
            .child(track)
    }

    pub(super) fn log_timeline(&self, lines: &[&Value], cx: &mut Context<Self>) -> Div {
        let t = self.theme;
        let Timeline { lanes, ticks } = timeline(lines);
        let mut panel = self
            .card()
            .flex_none()
            .pt_3()
            .pb_2()
            .pl(px(PAD_LEFT))
            .pr(px(PAD_RIGHT))
            .bg(t.sunken);
        for (level, markers) in LEVELS.into_iter().zip(lanes) {
            panel = panel.child(self.lane(level, markers, lines, cx));
        }
        panel.child(
            div()
                .flex()
                .justify_between()
                .ml(px(LABEL_WIDTH + LABEL_GAP))
                .min_h(px(20.))
                .pt_2()
                .font_family(MONO)
                .text_size(px(10.))
                .line_height(px(12.))
                .text_color(t.secondary)
                .children(ticks.into_iter().filter_map(|tick| {
                    chrono::DateTime::from_timestamp_millis(tick).map(format_clock)
                })),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(id: u64, level: &str, ts: &str) -> Value {
        json!({"id":id,"level":level,"ts":ts})
    }
    #[test]
    fn events_group_into_slots_over_a_minimum_span() {
        let lines = [
            line(3, "error", "2026-01-01T00:00:24Z"),
            line(2, "info", "2026-01-01T00:00:00.1Z"),
            line(1, "info", "2026-01-01T00:00:00Z"),
            line(0, "warn", "invalid"),
        ];
        let model = timeline(&lines.iter().collect::<Vec<_>>());
        assert_eq!(model.lanes[0].len(), 1);
        assert_eq!(model.lanes[0][0].entries, [1, 2]);
        assert_eq!(model.lanes[0][0].position, 0.);
        assert!(model.lanes[1].is_empty());
        assert_eq!(model.lanes[2][0].position, 1.);
        let single = timeline(&[&lines[0]]);
        assert_eq!(single.ticks[2] - single.ticks[0], MINIMUM_SPAN_MS);
        assert_eq!(single.lanes[2][0].position, 1.);
        assert!(timeline(&[]).ticks.is_empty());
    }
    #[test]
    fn pressing_a_marker_again_cycles_its_entries() {
        assert_eq!(next_entry(&[5, 4], None), 5);
        assert_eq!(next_entry(&[5, 4], Some(5)), 4);
        assert_eq!(next_entry(&[5, 4], Some(4)), 5);
    }
}
