use super::form::group_focus;
use super::*;
mod layout;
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
        let anchor = if selected { self.input.anchor } else { cursor };
        let cursor = layout::displayed_index(text, cursor, secret);
        let anchor = layout::displayed_index(text, anchor, secret);
        let display = if text.is_empty() {
            if placeholder.is_empty() {
                " ".to_owned()
            } else {
                placeholder.to_owned()
            }
        } else if secret {
            "•".repeat(text.chars().count())
        } else {
            text.to_owned()
        };
        let mut styled = gpui::StyledText::new(display);
        if cursor != anchor {
            let selected = gpui::HighlightStyle {
                background_color: Some(t.accent.opacity(0.38)),
                ..Default::default()
            };
            styled = styled.with_highlights([(anchor.min(cursor)..anchor.max(cursor), selected)]);
        }
        let id = key.to_owned();
        let path_editor =
            key == "path" && matches!(self.panel, Some("mkdir" | "moveFile" | "moveDirectory"));
        let multiline = matches!(key, "excludes" | "extraFlags") || path_editor;
        let geometry = layout::Layout {
            text: styled.layout().clone(),
            secret,
            multiline,
        };
        let pointer = geometry.clone();
        let keyboard = geometry.clone();
        let search = matches!(key, "filter" | "log-search" | "folderFilter");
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
        let input = gpui::canvas(
            |_, _, _| (),
            move |bounds, _, w, cx| {
                if focused && anchor == cursor {
                    layout::paint_caret(&geometry, cursor, t.text, w);
                }
                w.handle_input(
                    &input_handle,
                    native::Editor {
                        view,
                        key: input_key,
                        bounds,
                        layout: geometry,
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
            .debug_selector(|| format!("field-{key}"))
            .track_focus(&handle)
            .relative()
            .tab_stop(true)
            .role(if secret {
                Role::PasswordInput
            } else if multiline {
                Role::MultilineTextInput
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
            .when(focused, |d| {
                if search {
                    group_focus(d, t)
                } else {
                    d.shadow(t.focus_ring())
                }
            })
            .overflow_hidden()
            .whitespace_nowrap()
            .cursor_text()
            .when(multiline, |d| {
                d.whitespace_normal().min_h(px(68.)).py_1().items_start()
            })
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .when(text.is_empty(), |d| d.italic())
                    .child(styled),
            )
            .child(input)
            .on_click(cx.listener(move |s, e: &gpui::ClickEvent, _, cx| {
                let len = s.value(&id).len();
                let offset = if e.click_count() > 1 {
                    len
                } else {
                    pointer.offset(s.value(&id), e.position())
                };
                let anchor = if e.click_count() > 1 {
                    0
                } else if e.modifiers().shift && s.input.key == id {
                    s.value(&id).floor_char_boundary(s.input.anchor.min(len))
                } else {
                    offset
                };
                s.input = Selection {
                    key: id.clone(),
                    anchor,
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
                    "up" | "down" | "home" | "end" if multiline && !ctrl => {
                        let index = keyboard.navigate(text, sel.cursor, &k.key);
                        sel.place(index, k.modifiers.shift);
                    }
                    "home" => sel.place(0, k.modifiers.shift),
                    "end" => sel.place(text.len(), k.modifiers.shift),
                    "backspace" | "delete" => {
                        if sel.range().is_empty() {
                            sel.anchor = if k.key == "delete" { right } else { left };
                        }
                        replace = Some(String::new());
                    }
                    "enter" if path_editor && !k.modifiers.shift => {
                        cx.stop_propagation();
                        if !e.is_held && s.editor_session_valid() {
                            s.submit_path(cx);
                        }
                        cx.notify();
                        return;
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
    }
}
