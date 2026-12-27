//! Select control: a trigger with a popover list, matching @cujuju/solidjs-select-flyout.
use super::form::{ACCENT_BORDER, ACCENT_SUBTLE, CONTROL_HEIGHT};
use super::*;
use gpui::{Anchor, Bounds, Pixels};
use std::{cell::RefCell, rc::Rc};

const MENU_MAX_HEIGHT: f32 = 320.;
const MENU_MIN_WIDTH: f32 = 160.;
const MENU_GAP: f32 = 4.;
const CHEVRON_ROOM: f32 = 28.;

pub(crate) struct Choice {
    pub value: String,
    pub label: String,
    pub enabled: bool,
}
impl Choice {
    pub(crate) fn new(value: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            value: value.into(),
            label: label.into(),
            enabled: true,
        }
    }
}

/// The chosen value, and the text shown when no choice matches it.
pub(crate) struct Chosen<'a> {
    pub value: &'a str,
    pub placeholder: &'a str,
}
impl<'a> From<&'a str> for Chosen<'a> {
    fn from(value: &'a str) -> Self {
        Self {
            value,
            placeholder: "",
        }
    }
}

/// Trigger bounds from the last frame, plus the open list's scroll position.
#[derive(Default)]
pub(crate) struct SelectState {
    bounds: Rc<RefCell<HashMap<String, Bounds<Pixels>>>>,
    scroll: gpui::ScrollHandle,
}

/// The next selectable row from `from`, wrapping at both ends.
fn step(enabled: &[bool], from: Option<usize>, back: bool) -> Option<usize> {
    let count = enabled.len();
    let mut at = from;
    for _ in 0..count {
        let next = match (at, back) {
            (None, false) => 0,
            (None, true) => count - 1,
            (Some(i), false) => (i + 1) % count,
            (Some(i), true) => (i + count - 1) % count,
        };
        if enabled[next] {
            return Some(next);
        }
        at = Some(next);
    }
    None
}

impl Desktop {
    fn open_select(&mut self, key: &str, highlighted: Option<usize>) {
        self.view["dropdown"] = json!(key);
        self.view["dropdownIndex"] = json!(highlighted);
        if let Some(index) = highlighted {
            self.select.scroll.scroll_to_item(index);
        }
    }
    /// A select whose choice is handled by `action`. The trigger keeps keyboard focus while open.
    pub(crate) fn select<'a>(
        &self,
        key: &str,
        label: &str,
        current: impl Into<Chosen<'a>>,
        choices: Vec<Choice>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &str, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let Chosen { value, placeholder } = current.into();
        let open = self.view["dropdown"] == key;
        let selected = choices.iter().position(|c| c.value == value);
        let highlighted = self.view["dropdownIndex"]
            .as_u64()
            .map(|i| i as usize)
            .filter(|i| open && *i < choices.len());
        let shown = selected.map(|i| choices[i].label.clone());
        let choices = Rc::new(choices);
        let action = Rc::new(action);
        let choose = {
            let choices = choices.clone();
            Rc::new(move |s: &mut Self, index: usize, cx: &mut Context<Self>| {
                if choices[index].enabled {
                    s.view["dropdown"] = Value::Null;
                    action(s, &choices[index].value, cx);
                }
            })
        };
        let enabled: Rc<[bool]> = choices.iter().map(|c| c.enabled).collect();
        let (name, click_key) = (key.to_owned(), key.to_owned());
        let measured = self.select.bounds.clone();
        let from_keyboard = choose.clone();
        let mut trigger = row()
            .id(SharedString::from(format!("select-{key}")))
            .debug_selector({
                let key = key.to_owned();
                move || format!("select-{key}")
            })
            .relative()
            .focusable()
            .tab_stop(true)
            .role(Role::ComboBox)
            .aria_label(label.to_owned())
            .aria_expanded(open)
            .aria_value(shown.clone().unwrap_or_default())
            .min_w_0()
            .h(px(CONTROL_HEIGHT))
            .pl(px(10.))
            .pr(px(CHEVRON_ROOM))
            .rounded(px(6.))
            .border_1()
            .border_color(if open {
                t.accent.opacity(ACCENT_BORDER)
            } else {
                t.border_strong
            })
            .bg(t.input)
            .cursor_pointer()
            .hover(move |s| s.bg(t.hover))
            .focus_visible(move |s| s.shadow(t.focus_ring()))
            .child(
                gpui::canvas(
                    move |bounds, _, _| {
                        measured.borrow_mut().insert(name, bounds);
                    },
                    |_, _, _, _| (),
                )
                .absolute()
                .inset_0(),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .when(shown.is_none(), |d| d.italic())
                    .child(shown.unwrap_or_else(|| placeholder.to_owned())),
            )
            .child(
                div()
                    .absolute()
                    .right(px(8.))
                    .top_0()
                    .bottom_0()
                    .flex()
                    .items_center()
                    .child(icon("chevron-down", 14., t.secondary)),
            )
            .on_click(cx.listener(move |s, e: &gpui::ClickEvent, _, cx| {
                match highlighted.filter(|_| e.is_keyboard()) {
                    Some(index) => from_keyboard(s, index, cx),
                    None if open => s.view["dropdown"] = Value::Null,
                    None => s.open_select(&click_key, selected),
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .on_key_down({
                let key = key.to_owned();
                let enabled = enabled.clone();
                cx.listener(move |s, e: &gpui::KeyDownEvent, _, cx| {
                    let next = match e.keystroke.key.as_str() {
                        "down" | "up" if !open => selected.or_else(|| step(&enabled, None, false)),
                        "down" => step(&enabled, highlighted, false),
                        "up" => step(&enabled, highlighted, true),
                        "home" if open => step(&enabled, None, false),
                        "end" if open => step(&enabled, None, true),
                        "tab" if open => {
                            s.view["dropdown"] = Value::Null;
                            cx.notify();
                            return;
                        }
                        _ => return,
                    };
                    s.open_select(&key, next);
                    cx.stop_propagation();
                    cx.notify();
                })
            });
        let Some(target) = self
            .select
            .bounds
            .borrow()
            .get(key)
            .copied()
            .filter(|_| open)
        else {
            return trigger;
        };
        let rows = choices.iter().enumerate().map(|(i, choice)| {
            let choose = choose.clone();
            let active = selected == Some(i);
            let fill = match (active, highlighted == Some(i)) {
                (true, true) => t.accent_light.opacity(0.2),
                (true, false) => t.accent.opacity(ACCENT_SUBTLE),
                (false, true) => t.hover,
                (false, false) => gpui::transparent_black(),
            };
            row()
                .id(SharedString::from(format!("select-{key}-{i}")))
                .role(Role::ListBoxOption)
                .aria_label(choice.label.clone())
                .aria_selected(active)
                .flex_none()
                .px_3()
                .py_2()
                .bg(fill)
                .text_color(if active { t.accent_light } else { t.text })
                .child(div().min_w_0().truncate().child(choice.label.clone()))
                .map(|d| {
                    if !choice.enabled {
                        return d.opacity(0.5).cursor_default();
                    }
                    d.cursor_pointer()
                        .hover(move |d| {
                            d.bg(if active {
                                t.accent_light.opacity(0.2)
                            } else {
                                t.hover
                            })
                        })
                        .on_click(cx.listener(move |s, _, _, cx| {
                            choose(s, i, cx);
                            cx.stop_propagation();
                            cx.notify();
                        }))
                })
        });
        let menu = div()
            .id(SharedString::from(format!("menu-{key}")))
            .debug_selector({
                let key = key.to_owned();
                move || format!("menu-{key}")
            })
            .role(Role::ListBox)
            .aria_label(label.to_owned())
            .occlude()
            .flex()
            .flex_col()
            .w(target.size.width.max(px(MENU_MIN_WIDTH)))
            .max_h(px(MENU_MAX_HEIGHT))
            .overflow_y_scroll()
            .track_scroll(&self.select.scroll)
            .py_1()
            .rounded(px(6.))
            .border_1()
            .border_color(t.border)
            .bg(t.raised)
            .shadow_lg()
            .children(rows)
            .on_mouse_down_out(cx.listener(move |s, e: &gpui::MouseDownEvent, _, cx| {
                // The trigger's own click closes the list.
                if !target.contains(&e.position) {
                    s.view["dropdown"] = Value::Null;
                    cx.notify();
                }
            }));
        trigger = trigger.child(gpui::deferred(
            gpui::anchored()
                .anchor(Anchor::TopLeft)
                .attach(target, Anchor::BottomLeft)
                .offset(gpui::point(px(0.), px(MENU_GAP)))
                .child(menu),
        ));
        trigger
    }
    /// A select bound to the form value `key`.
    pub(crate) fn dropdown(
        &self,
        key: &str,
        label: &str,
        placeholder: &str,
        choices: Vec<Choice>,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let field = key.to_owned();
        self.select(
            key,
            label,
            Chosen {
                value: self.value(key),
                placeholder,
            },
            choices,
            cx,
            move |s, value, _| {
                s.fields.insert(field.clone(), value.into());
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keyboard_steps_skip_disabled_rows_and_wrap() {
        let rows = [false, true, false, true];
        assert_eq!(step(&rows, None, false), Some(1));
        assert_eq!(step(&rows, Some(1), false), Some(3));
        assert_eq!(step(&rows, Some(3), false), Some(1));
        assert_eq!(step(&rows, Some(1), true), Some(3));
        assert_eq!(step(&[false], None, false), None);
        assert_eq!(step(&[], None, true), None);
    }
}
