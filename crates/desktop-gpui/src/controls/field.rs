use super::*;
mod native;
#[derive(Default)]
pub(crate) struct Selection {
    key: String,
    anchor: usize,
    cursor: usize,
    marked: Option<std::ops::Range<usize>>,
}
impl Selection {
    pub(crate) fn end_composition(&mut self) {
        self.marked = None
    }
    fn ensure(&mut self, key: &str, text: &str) {
        let valid = |r: std::ops::Range<usize>| {
            text.is_char_boundary(r.start) && text.is_char_boundary(r.end)
        };
        if self.key != key || !valid(self.range()) || self.marked.clone().is_some_and(|r| !valid(r))
        {
            self.key = key.to_owned();
            self.marked = None;
            self.place(text.len(), false);
        }
    }
    fn range(&self) -> std::ops::Range<usize> {
        self.anchor.min(self.cursor)..self.anchor.max(self.cursor)
    }
    fn place(&mut self, index: usize, extend: bool) {
        self.cursor = index;
        if !extend {
            self.anchor = index;
        }
    }
}

impl Desktop {
    pub(crate) fn field(
        &self,
        key: &str,
        placeholder: &str,
        secret: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let text = self.value(key);
        let focused = self.active_field.as_deref() == Some(key);
        let selected = focused && self.input.key == key;
        let cursor = if selected {
            self.input.cursor.min(text.len())
        } else {
            text.len()
        };
        let cursor = text.floor_char_boundary(cursor);
        let display = |s: &str| {
            if secret {
                "•".repeat(s.chars().count())
            } else {
                s.to_owned()
            }
        };
        let id = key.to_owned();
        let multiline = matches!(key, "excludes" | "extraFlags");
        let search = matches!(key, "filter" | "log-search");
        let search_icon = 14.;
        let inset = if search { 12. + search_icon + 8. } else { 12. };
        let key = id.clone();
        let handle = self
            .field_handles
            .borrow_mut()
            .entry(key.clone())
            .or_insert_with(|| cx.focus_handle().tab_stop(true))
            .clone();
        let input_handle = handle.clone();
        let view = cx.entity();
        let input_key = key.clone();
        let origin = std::rc::Rc::new(std::cell::Cell::new(px(0.)));
        let start = origin.clone();
        let input = gpui::canvas(
            |_, _, _| (),
            move |bounds, _, w, cx| {
                start.set(bounds.left());
                w.handle_input(
                    &input_handle,
                    native::Editor {
                        view,
                        key: input_key,
                        bounds,
                        secret,
                        multiline,
                    },
                    cx,
                );
            },
        )
        .absolute()
        .top_0()
        .bottom_0()
        .left(px(inset))
        .right_3();
        row()
            .id(format!("field-{key}"))
            .track_focus(&handle)
            .relative()
            .tab_stop(true)
            .role(if secret {
                Role::PasswordInput
            } else {
                Role::TextInput
            })
            .aria_label(placeholder.to_owned())
            .flex_grow(1.)
            .min_w(px(60.))
            .min_h(px(32.))
            .gap_0()
            .px_3()
            .when(search, |d| {
                d.child(icon("search", search_icon, t.secondary).mr_2())
            })
            .rounded(px(6.))
            .bg(t.input)
            .border_1()
            .border_color(t.border_strong)
            .focus(move |s| s.border_color(t.accent_light))
            .overflow_hidden()
            .whitespace_nowrap()
            .cursor_text()
            .when(multiline, |d| {
                d.whitespace_normal().min_h(px(80.)).items_start()
            })
            .child(input)
            .on_click(cx.listener(move |s, e: &gpui::ClickEvent, w, cx| {
                let len = s.value(&id).len();
                let offset = if multiline || e.click_count() > 1 {
                    len
                } else {
                    native::offset_at(s.value(&id), secret, e.position().x - origin.get(), w)
                };
                s.input = Selection {
                    key: id.clone(),
                    anchor: if e.click_count() > 1 { 0 } else { offset },
                    cursor: offset,
                    marked: None,
                };
                cx.notify();
            }))
            .on_key_down(cx.listener(move |s, e: &gpui::KeyDownEvent, _, cx| {
                let k = &e.keystroke;
                let ctrl = k.modifiers.control || k.modifiers.platform;
                let text = s.fields.entry(key.clone()).or_default();
                let sel = &mut s.input;
                sel.ensure(&key, text);
                if sel.marked.is_some() {
                    return;
                }
                let left = text[..sel.cursor]
                    .char_indices()
                    .next_back()
                    .map_or(0, |(i, _)| i);
                let right = text[sel.cursor..]
                    .chars()
                    .next()
                    .map_or(sel.cursor, |c| sel.cursor + c.len_utf8());
                let mut replace = None;
                match k.key.as_str() {
                    "a" if ctrl => {
                        sel.anchor = 0;
                        sel.cursor = text.len();
                    }
                    "v" if ctrl => replace = cx.read_from_clipboard().and_then(|v| v.text()),
                    "c" | "x" if ctrl && !secret => {
                        cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                            text[sel.range()].to_owned(),
                        ));
                        if k.key == "x" {
                            replace = Some(String::new());
                        }
                    }
                    "left" => sel.place(left, k.modifiers.shift),
                    "right" => sel.place(right, k.modifiers.shift),
                    "home" => sel.place(0, k.modifiers.shift),
                    "end" => sel.place(text.len(), k.modifiers.shift),
                    "backspace" | "delete" => {
                        if sel.range().is_empty() {
                            sel.anchor = if k.key == "delete" { right } else { left };
                        }
                        replace = Some(String::new());
                    }
                    "enter" if multiline => replace = Some("\n".into()),
                    "tab" | "escape" | "enter" => return,
                    _ => return,
                }
                if let Some(mut input) = replace {
                    input.retain(|c| !c.is_control() || (multiline && c == '\n'));
                    let range = sel.range();
                    let next = range.start + input.len();
                    text.replace_range(range, &input);
                    sel.place(next, false);
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .when(text.is_empty(), |b| {
                b.when(focused, |b| b.child(div().w_px().h(px(16.)).bg(t.text)))
                    .child(
                        div()
                            .text_color(t.text)
                            .italic()
                            .child(placeholder.to_owned()),
                    )
            })
            .when(!text.is_empty(), |b| {
                let anchor = if selected {
                    text.floor_char_boundary(self.input.anchor.min(text.len()))
                } else {
                    cursor
                };
                let start = anchor.min(cursor);
                let end = anchor.max(cursor);
                b.child(display(&text[..start]))
                    .when(focused && start == end, |b| {
                        b.child(div().w_px().h(px(16.)).bg(t.text))
                    })
                    .when(start < end, |b| {
                        b.child(
                            div()
                                .bg(t.accent.opacity(0.38))
                                .child(display(&text[start..end])),
                        )
                    })
                    .child(display(&text[end..]))
            })
    }
}
