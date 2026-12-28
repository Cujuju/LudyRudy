use super::*;
use gpui::{DecorationRun, LineLayout, Pixels, RenderOnce, TextAlign};

// Fixed, single-line UI labels. Leave filenames, editable text and wrapped prose to GPUI.
#[derive(IntoElement)]
struct Tracked {
    text: SharedString,
    size: Pixels,
    height: Pixels,
    spacing: Pixels,
}

fn spaced(line: &LineLayout, spacing: Pixels) -> LineLayout {
    let mut runs = line.runs.clone();
    let mut advance = px(0.);
    let mut previous = None;
    for run in &mut runs {
        let mut glyphs = std::mem::take(&mut run.glyphs).into_vec();
        for glyph in &mut glyphs {
            // Marks belonging to the same shaped cluster move together.
            if previous.is_some_and(|index| index != glyph.index) {
                advance += spacing;
            }
            glyph.position.x += advance;
            previous = Some(glyph.index);
        }
        run.glyphs = gpui::ShapedGlyphs::from_vec(glyphs);
    }
    LineLayout {
        width: line.width + advance,
        font_size: line.font_size,
        ascent: line.ascent,
        descent: line.descent,
        len: line.len,
        runs,
    }
}

impl RenderOnce for Tracked {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let run = window.text_style().to_run(self.text.len());
        let decoration = DecorationRun {
            len: run.len as u32,
            color: run.color,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        let line = window
            .text_system()
            .layout_line(self.text, self.size, &[run], None);
        let layout = spaced(&line, self.spacing);
        let width = layout.width;
        gpui::canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
                if let Err(error) = layout.paint(
                    bounds.origin,
                    self.height,
                    TextAlign::Left,
                    None,
                    &[decoration],
                    window,
                    cx,
                ) {
                    log::warn!("Could not paint heading. {error}");
                }
            },
        )
        .w(width)
        .h(self.height.ceil())
        .flex_none()
    }
}

fn tracked(
    id: impl Into<gpui::ElementId>,
    text: SharedString,
    size: f32,
    height: f32,
    em: f32,
) -> Stateful<Div> {
    div()
        .id(id)
        .role(Role::Label)
        .aria_label(text.clone())
        .child(Tracked {
            text,
            size: px(size),
            height: px(height),
            spacing: px(size * em),
        })
}

pub(crate) fn title(text: &'static str) -> Stateful<Div> {
    tracked("page-heading", text.into(), 25., 30., -0.035)
        .role(Role::Heading)
        .aria_level(1)
        .font_weight(FontWeight(670.))
}

pub(crate) fn settings_heading(text: &'static str) -> Stateful<Div> {
    tracked("settings-heading", text.into(), 22., 33., -0.03)
        .role(Role::Heading)
        .aria_level(2)
        .font_weight(FontWeight(650.))
}

pub(crate) fn section_heading(text: &'static str, color: Hsla) -> Stateful<Div> {
    tracked(format!("section-{text}"), text.into(), 11., 16.5, 0.08)
        .role(Role::Heading)
        .aria_level(2)
        .font_weight(FontWeight(650.))
        .text_color(color)
}

/// `h2` in a panel or dialog header.
pub(crate) fn panel_heading(text: impl Into<SharedString>) -> Div {
    div()
        .text_size(px(15.))
        .line_height(relative(1.5))
        .font_weight(FontWeight::BOLD)
        .child(text.into())
}

pub(crate) fn sidebar_group(text: &'static str) -> Stateful<Div> {
    tracked(format!("group-{text}"), text.into(), 10., 15., 0.08).font_weight(FontWeight::SEMIBOLD)
}

pub(crate) fn display_text(
    id: &'static str,
    text: impl Into<SharedString>,
    compact: bool,
) -> Stateful<Div> {
    let size = if compact { 15. } else { 25. };
    tracked(id, text.into(), size, size * 1.5, -0.04).font_weight(FontWeight::BOLD)
}

#[test]
fn tracking_moves_whole_clusters_across_runs_without_changing_cached_layout() {
    use gpui::{FontId, GlyphId, ShapedGlyph, ShapedRun, point};
    let glyph = |index, x| ShapedGlyph {
        id: GlyphId(0),
        position: point(px(x), px(0.)),
        index,
        is_emoji: false,
    };
    let line = LineLayout {
        width: px(25.),
        runs: vec![
            ShapedRun {
                font_id: FontId(0),
                glyphs: [glyph(0, 0.), glyph(1, 8.), glyph(1, 10.)]
                    .into_iter()
                    .collect(),
            },
            ShapedRun {
                font_id: FontId(1),
                glyphs: [glyph(4, 18.)].into_iter().collect(),
            },
        ],
        ..Default::default()
    };
    for amount in [-1., 0.8] {
        let result = spaced(&line, px(amount));
        assert_eq!(result.width, px(25. + 2. * amount));
        assert_eq!(result.runs[0].glyphs[0].position.x, px(0.));
        assert_eq!(result.runs[0].glyphs[1].position.x, px(8. + amount));
        assert_eq!(result.runs[0].glyphs[2].position.x, px(10. + amount));
        assert_eq!(result.runs[1].glyphs[0].position.x, px(18. + 2. * amount));
    }
    assert_eq!(line.runs[1].glyphs[0].position.x, px(18.));
}
