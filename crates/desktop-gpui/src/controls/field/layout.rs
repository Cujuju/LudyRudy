use gpui::{Bounds, Pixels, Point, TextLayout, point, px, size};
use std::ops::Range;

// Use the actual painted glyphs for pointer, keyboard, selection and IME geometry.
#[derive(Clone, Default)]
pub(super) struct Layout {
    pub text: TextLayout,
    pub secret: bool,
    pub multiline: bool,
}

pub(super) fn displayed_index(value: &str, byte: usize, secret: bool) -> usize {
    let byte = value.floor_char_boundary(byte.min(value.len()));
    if secret {
        value[..byte].chars().count() * '•'.len_utf8()
    } else {
        byte
    }
}

impl Layout {
    pub fn offset(&self, value: &str, position: Point<Pixels>) -> usize {
        let mut local = position - self.text.bounds().origin;
        if !self.multiline {
            local.y = px(0.);
        }
        if local.y < px(0.) || value.is_empty() {
            return 0;
        }
        let height = self.text.line_height();
        let mut start = 0;
        for line in self.text.line_layouts() {
            let rows = line.size(height).height;
            if local.y < rows {
                let index = line
                    .closest_index_for_position(local, height)
                    .unwrap_or_else(|edge| edge);
                let byte = start + index;
                if self.secret {
                    return value
                        .char_indices()
                        .nth(byte / '•'.len_utf8())
                        .map_or(value.len(), |(i, _)| i);
                }
                return value.floor_char_boundary(byte.min(value.len()));
            }
            local.y -= rows;
            start += line.len() + '\n'.len_utf8();
        }
        value.len()
    }

    // GPUI returns the preceding row's right edge for a byte shared by two rows.
    fn position(&self, mut byte: usize) -> Option<Point<Pixels>> {
        let height = self.text.line_height();
        let mut origin = self.text.bounds().origin;
        for line in self.text.line_layouts() {
            if byte <= line.len() {
                for (row, boundary) in line.wrap_boundaries().iter().enumerate() {
                    let first = &line.runs()[boundary.run_ix].glyphs[boundary.glyph_ix];
                    if first.index == byte {
                        return Some(origin + point(px(0.), height * (row + 1)));
                    }
                }
                return Some(origin + line.position_for_index(byte, height)?);
            }
            byte -= line.len() + '\n'.len_utf8();
            origin.y += line.size(height).height;
        }
        None
    }

    pub fn bounds(&self, value: &str, range: Range<usize>) -> Option<Bounds<Pixels>> {
        let start = self.position(displayed_index(value, range.start, self.secret))?;
        let end = self.position(displayed_index(value, range.end, self.secret))?;
        let height = self.text.line_height();
        let width = if start.y == end.y {
            end.x - start.x
        } else {
            self.text.bounds().right() - start.x
        };
        Some(Bounds::new(start, size(width.max(px(1.)), height)))
    }

    pub fn navigate(&self, value: &str, cursor: usize, key: &str) -> usize {
        let Some(mut p) = self.position(cursor) else {
            return cursor;
        };
        let height = self.text.line_height();
        p.y += height / 2.;
        match key {
            "up" => p.y -= height,
            "down" => p.y += height,
            "home" => p.x = self.text.bounds().left(),
            "end" => p.x = self.text.bounds().right(),
            _ => return cursor,
        }
        let target = self.offset(value, p);
        if key == "end" && self.position(target).is_some_and(|end| end.y > p.y) {
            return value[..target]
                .char_indices()
                .next_back()
                .map_or(0, |(i, _)| i);
        }
        target
    }
}

pub(super) fn paint_caret(
    layout: &Layout,
    cursor: usize,
    color: gpui::Hsla,
    window: &mut gpui::Window,
) {
    if let Some(p) = layout.position(cursor) {
        let height = px(16.);
        let origin = point(p.x, p.y + (layout.text.line_height() - height) / 2.);
        window.paint_quad(gpui::fill(Bounds::new(origin, size(px(1.), height)), color));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, StyledText, Window, div, prelude::*};

    const VALUE: &str = "alpha beta gamma delta epsilon zeta eta theta\n\n東京😀\n";

    struct Sample(Layout);
    impl Render for Sample {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let text = StyledText::new(VALUE);
            self.0.text = text.layout().clone();
            div().w(px(80.)).whitespace_normal().child(text)
        }
    }

    #[gpui::test]
    fn wrapped_and_empty_rows_round_trip_between_mouse_and_caret(cx: &mut gpui::TestAppContext) {
        let (view, cx) = cx.add_window_view(|_, _| {
            Sample(Layout {
                multiline: true,
                ..Default::default()
            })
        });
        cx.update(|w, cx| {
            w.draw(cx).clear(cx);
            let layout = &view.read(cx).0;
            let height = layout.text.line_height();
            let origin = layout.text.bounds().origin;
            let first = layout.text.line_layouts()[0].clone();
            assert!(!first.wrap_boundaries().is_empty());
            for row in 1..=first.wrap_boundaries().len() {
                let start = origin + point(px(0.), height * row);
                let byte = layout.offset(VALUE, start + point(px(0.), height / 2.));
                assert_eq!(layout.bounds(VALUE, byte..byte).unwrap().origin, start);
                assert_eq!(layout.navigate(VALUE, byte, "home"), byte);
                assert_eq!(
                    layout.navigate(VALUE, byte, "up"),
                    layout.offset(VALUE, start - point(px(0.), height / 2.))
                );
            }
            for byte in [
                VALUE.find("\n\n").unwrap() + 1,
                VALUE.find("東京").unwrap(),
                VALUE.len(),
            ] {
                let p = layout.bounds(VALUE, byte..byte).unwrap().origin;
                assert_eq!(layout.offset(VALUE, p + point(px(0.), height / 2.)), byte);
            }
        });
    }
}
