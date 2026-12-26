use super::*;
use gpui::{Entity, InputHandler, Pixels, Point, UTF16Selection};
use std::ops::Range;

pub(super) struct Editor {
    pub view: Entity<Desktop>,
    pub key: String,
    pub bounds: Bounds<Pixels>,
    pub secret: bool,
    pub multiline: bool,
}

fn to_byte(text: &str, offset: usize) -> usize {
    let mut units = 0;
    for (i, c) in text.char_indices() {
        units += c.len_utf16();
        if units > offset {
            return i;
        }
    }
    text.len()
}
fn bytes_for(text: &str, r: Range<usize>) -> Range<usize> {
    let a = to_byte(text, r.start);
    a..to_byte(text, r.end).max(a)
}
fn units_for(text: &str, r: Range<usize>) -> Range<usize> {
    let units = |i: usize| {
        text[..text.floor_char_boundary(i.min(text.len()))]
            .encode_utf16()
            .count()
    };
    units(r.start)..units(r.end)
}
impl Editor {
    fn replace(
        &self,
        range: Option<Range<usize>>,
        input: &str,
        mark: bool,
        selection: Option<Range<usize>>,
        cx: &mut App,
    ) {
        self.view.update(cx, |s, cx| {
            let value = s.fields.entry(self.key.clone()).or_default();
            let sel = &mut s.input;
            sel.ensure(&self.key, value);
            let target = range
                .map(|r| bytes_for(value, r))
                .or_else(|| sel.marked.take())
                .unwrap_or_else(|| sel.range());
            let insert: String = input
                .chars()
                .filter(|c| !c.is_control() || self.multiline && *c == '\n')
                .collect();
            let start = target.start;
            value.replace_range(target, &insert);
            sel.marked = (mark && !insert.is_empty()).then_some(start..start + insert.len());
            if let Some(selection) = selection {
                let r = bytes_for(&insert, selection);
                sel.anchor = start + r.start;
                sel.cursor = start + r.end;
            } else {
                sel.place(start + insert.len(), false);
            }
            cx.notify()
        })
    }
}
impl InputHandler for Editor {
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        cx: &mut App,
    ) -> Option<UTF16Selection> {
        let s = self.view.read(cx);
        let value = s.value(&self.key);
        let (range, reversed) = if s.input.key == self.key {
            (s.input.range(), s.input.cursor < s.input.anchor)
        } else {
            (value.len()..value.len(), false)
        };
        Some(UTF16Selection {
            range: units_for(value, range),
            reversed,
        })
    }
    fn text_length_utf16(&mut self, _: &mut Window, cx: &mut App) -> Option<usize> {
        Some(self.view.read(cx).value(&self.key).encode_utf16().count())
    }
    fn marked_text_range(&mut self, _: &mut Window, cx: &mut App) -> Option<Range<usize>> {
        let s = self.view.read(cx);
        if s.input.key != self.key {
            return None;
        }
        Some(units_for(s.value(&self.key), s.input.marked.clone()?))
    }
    fn text_for_range(
        &mut self,
        range: Range<usize>,
        adjusted: &mut Option<Range<usize>>,
        _: &mut Window,
        cx: &mut App,
    ) -> Option<String> {
        if self.secret {
            return None;
        }
        let text = self.view.read(cx).value(&self.key);
        let bytes = bytes_for(text, range);
        *adjusted = Some(units_for(text, bytes.clone()));
        Some(text[bytes].to_owned())
    }
    fn unmark_text(&mut self, _: &mut Window, cx: &mut App) {
        self.view.update(cx, |s, cx| {
            if s.input.key == self.key {
                s.input.marked = None;
                cx.notify()
            }
        })
    }
    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        _: &mut Window,
        cx: &mut App,
    ) {
        self.replace(range, text, false, None, cx)
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        _: &mut Window,
        cx: &mut App,
    ) {
        self.replace(range, text, true, selected, cx)
    }
    fn set_selected_text_range(&mut self, range: Range<usize>, _: &mut Window, cx: &mut App) {
        self.view.update(cx, |s, cx| {
            let r = bytes_for(s.value(&self.key), range);
            s.input = Selection {
                key: self.key.clone(),
                anchor: r.start,
                cursor: r.end,
                marked: None,
            };
            cx.notify()
        })
    }
    fn element_bounds(&mut self, _: &mut Window, _: &mut App) -> Option<Bounds<Pixels>> {
        Some(self.bounds)
    }
    fn bounds_for_range(
        &mut self,
        range: Range<usize>,
        w: &mut Window,
        cx: &mut App,
    ) -> Option<Bounds<Pixels>> {
        let value = self.view.read(cx).value(&self.key);
        let r = bytes_for(value, range);
        let (line, indices) = layout(value, self.secret, w);
        let x = |i| line.x_for_index(indices(i));
        let mut b = self.bounds;
        b.origin.x += x(r.start);
        b.size.width = (x(r.end) - x(r.start)).max(px(1.));
        Some(b)
    }
    fn character_index_for_point(
        &mut self,
        p: Point<Pixels>,
        w: &mut Window,
        cx: &mut App,
    ) -> Option<usize> {
        let value = self.view.read(cx).value(&self.key);
        let offset = offset_at(value, self.secret, p.x - self.bounds.left(), w);
        Some(value[..offset].encode_utf16().count())
    }
}

fn layout<'a>(
    text: &'a str,
    secret: bool,
    w: &Window,
) -> (gpui::ShapedLine, impl Fn(usize) -> usize + 'a) {
    let display = if secret {
        "•".repeat(text.chars().count())
    } else {
        text.replace('\n', " ")
    };
    let style = w.text_style();
    let run = gpui::TextRun {
        len: display.len(),
        font: style.font(),
        color: style.color,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    (
        w.text_system()
            .shape_line(display.into(), px(13.), &[run], None),
        move |byte| {
            if secret {
                text[..byte].chars().count() * '•'.len_utf8()
            } else {
                byte
            }
        },
    )
}
pub(super) fn offset_at(value: &str, secret: bool, x: Pixels, w: &Window) -> usize {
    let (line, _) = layout(value, secret, w);
    let offset = line.closest_index_for_x(x);
    if secret {
        value
            .char_indices()
            .nth(offset / '•'.len_utf8())
            .map_or(value.len(), |(i, _)| i)
    } else {
        value.floor_char_boundary(offset.min(value.len()))
    }
}

#[test]
fn composition_offsets_never_split_surrogates() {
    let text = "a😀東京";
    assert_eq!(bytes_for(text, 1..3), 1..5);
    assert_eq!(bytes_for(text, 2..4), 1..8);
    assert_eq!(units_for(text, 5..11), 3..5);
}

#[cfg(test)]
#[gpui::test]
fn marked_text_is_replaced_and_secret_text_is_private(cx: &mut gpui::TestAppContext) {
    let (view, cx) = cx.add_window_view(Desktop::fixture);
    let mut editor = Editor {
        view: view.clone(),
        key: "filter".into(),
        bounds: Bounds::default(),
        secret: false,
        multiline: false,
    };
    cx.update(|w, cx| {
        editor.replace_text_in_range(None, "a😀", w, cx);
        editor.replace_and_mark_text_in_range(None, "あ", Some(1..1), w, cx);
        assert_eq!(editor.marked_text_range(w, cx), Some(3..4));
        editor.replace_text_in_range(None, "東京", w, cx);
        assert_eq!(editor.marked_text_range(w, cx), None);
        assert_eq!(view.read(cx).value("filter"), "a😀東京");
        assert_eq!(
            editor.selected_text_range(false, w, cx).unwrap().range,
            5..5
        );
        editor.secret = true;
        assert!(editor.text_for_range(0..5, &mut None, w, cx).is_none());
    });
}
