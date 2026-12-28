use super::form::group_focus;
use super::*;
use cujuju_ui::input::{TextInput, TextInputStyle};
use gpui::{Entity, Focusable};
use std::{cell::RefCell, rc::Rc};

const MULTILINE_ROWS: usize = 3;
const SELECTION_OPACITY: f32 = 0.38;

// Native inputs normalize line endings. Keep the original until the user edits the text.
struct Projection {
    source: String,
    displayed: String,
}

#[derive(Clone)]
pub(crate) struct FieldEditor {
    pub(crate) input: Entity<TextInput>,
    projection: Rc<RefCell<Option<Projection>>>,
}

#[derive(IntoElement)]
struct Field {
    editor: FieldEditor,
    value: String,
    masked: bool,
}

impl RenderOnce for Field {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        self.editor.input.update(cx, |input, cx| {
            input.set_masked(self.masked, window, cx);
            let mut projection = self.editor.projection.borrow_mut();
            let source = projection
                .as_ref()
                .map_or(input.text(), |p| p.source.as_str());
            if source != self.value {
                input.set_text(&self.value, window, cx);
                *projection = (input.text() != self.value).then(|| Projection {
                    source: self.value,
                    displayed: input.text().to_owned(),
                });
            }
        });
        self.editor.input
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
        self.named_field(key, placeholder, secret, placeholder, cx)
    }

    pub(crate) fn named_field(
        &self,
        key: &str,
        placeholder: &str,
        secret: bool,
        label: &str,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let focused = self.active_field.as_deref() == Some(key);
        let path_editor =
            key == "path" && matches!(self.panel, Some("mkdir" | "moveFile" | "moveDirectory"));
        let multiline = matches!(key, "excludes" | "extraFlags") || path_editor;
        let search = matches!(key, "filter" | "log-search" | "folderFilter");
        let value = self.value(key).to_owned();
        let editor = self
            .editors
            .borrow_mut()
            .entry(key.to_owned())
            .or_insert_with(|| {
                let editor = cx.new(|cx| {
                    let field = if multiline {
                        TextInput::multiline(&value, MULTILINE_ROWS, cx).soft_wrap()
                    } else {
                        TextInput::new(&value, cx)
                    };
                    let field = if path_editor {
                        field.submit_on_enter()
                    } else {
                        field
                    };
                    field.plain().masked(secret).filter_controls()
                });
                let id = key.to_owned();
                cx.observe(&editor, move |s, editor, cx| {
                    let editors = s.editors.borrow();
                    let Some(current) = editors.get(&id).filter(|e| e.input == editor) else {
                        return;
                    };
                    let text = editor.read(cx).text();
                    let mut projection = current.projection.borrow_mut();
                    if projection.as_ref().is_some_and(|p| p.displayed == text) {
                        return;
                    }
                    *projection = None;
                    if s.value(&id) != text {
                        s.fields.insert(id.clone(), text.to_owned());
                        cx.notify();
                    }
                })
                .detach();
                FieldEditor {
                    input: editor,
                    projection: Default::default(),
                }
            })
            .clone();
        editor.input.update(cx, |e, cx| {
            e.set_placeholder(placeholder.to_owned().into(), cx);
            e.set_aria_label(label.to_owned().into(), cx);
            e.set_style(
                TextInputStyle {
                    caret_width: px(1.),
                    caret_color: Some(t.text.into()),
                    caret_on_top: true,
                    selection_color: Some(t.accent.opacity(SELECTION_OPACITY).into()),
                    row_height: px(LINE),
                },
                cx,
            );
        });
        self.field_handles
            .borrow_mut()
            .insert(key.to_owned(), editor.input.focus_handle(cx));
        let key = key.to_owned();
        let pointer = editor.input.clone();
        let keyboard = editor.input.clone();
        row()
            .id(format!("field-{key}"))
            .debug_selector(|| format!("field-{key}"))
            .flex_grow(1.)
            .min_w(px(60.))
            .min_h(px(32.))
            .gap_0()
            .px_3()
            .when(search, |d| d.child(icon("search", 14., t.secondary).mr_2()))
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
            .cursor_text()
            .when(multiline, |d| d.min_h(px(68.)).pt_1().items_start())
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .h(px(if multiline {
                        (LINE * MULTILINE_ROWS as f32).ceil()
                    } else {
                        LINE
                    }))
                    .when(value.is_empty(), |d| d.italic())
                    .child(Field {
                        editor,
                        value,
                        masked: secret,
                    }),
            )
            .on_mouse_down(MouseButton::Left, move |event, w, cx| {
                pointer.update(cx, |input, cx| input.press_padding(event, w, cx));
            })
            .when(path_editor, |d| {
                d.on_key_down(cx.listener(move |s, e: &gpui::KeyDownEvent, _, cx| {
                    if e.keystroke.key == "enter"
                        && !e.keystroke.modifiers.shift
                        && !keyboard.read(cx).is_composing()
                    {
                        cx.stop_propagation();
                        if !e.is_held && s.editor_session_valid() {
                            s.submit_path(cx);
                        }
                        cx.notify();
                    }
                }))
            })
    }
}

#[cfg(test)]
mod tests;
