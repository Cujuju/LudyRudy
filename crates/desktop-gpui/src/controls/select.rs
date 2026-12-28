//! Select control: a trigger with a popover list, matching @cujuju/solidjs-select-flyout.
use super::form::{ACCENT_BORDER, ACCENT_SUBTLE, CONTROL_HEIGHT};
use super::*;
use cujuju_ui::controls::{SelectFlyout, SelectOption, SelectStyle, select_flyout};
use gpui::StyleRefinement;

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

impl Desktop {
    /// A select whose choice is handled by `action`. The trigger keeps keyboard focus while open.
    pub(crate) fn select<'a>(
        &self,
        key: &str,
        label: &str,
        current: impl Into<Chosen<'a>>,
        choices: Vec<Choice>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &str, &mut Context<Self>) + 'static,
    ) -> SelectFlyout {
        let t = self.theme;
        let Chosen { value, placeholder } = current.into();
        let selected = choices.iter().any(|choice| choice.value == value);
        let options = choices
            .into_iter()
            .map(|choice| SelectOption::new(choice.value, choice.label).disabled(!choice.enabled));
        let owner = cx.weak_entity();
        let menu_owner = owner.clone();
        let id = SharedString::from(format!("select-{key}"));
        let menu_key = id.to_string();
        let open = self.view["dropdown"] == menu_key;
        select_flyout(
            id.clone(),
            label.to_owned(),
            selected.then(|| value.to_owned().into()),
            options,
            move |value, _, cx| {
                let _ = owner.update(cx, |s, cx| {
                    action(s, value, cx);
                    cx.notify();
                });
            },
        )
        .controlled_open(open)
        .on_open_change(move |show, _, cx| {
            let _ = menu_owner.update(cx, |s, cx| {
                if show || s.view["dropdown"] == menu_key {
                    s.view["dropdown"] = if show { json!(menu_key) } else { Value::Null };
                    cx.notify();
                }
            });
        })
        .placeholder(placeholder.to_owned())
        .without_typeahead()
        .match_trigger_width()
        .truncate_labels()
        .anchor_insets(px(1.).into())
        .panel_scrollbar(t.hover)
        .selected_highlight(StyleRefinement::default().bg(t.accent_light.opacity(0.2)))
        .trigger(move |text, open| {
            row()
                .debug_selector(move || id.to_string())
                .relative()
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
                .hover(move |s| s.bg(t.hover))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .when(!selected, |d| d.italic())
                        .child(text),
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
        })
        .with_style(SelectStyle {
            root: StyleRefinement::default().min_w_0().flex_shrink(1.),
            focus_visible: StyleRefinement::default().shadow(t.focus_ring()),
            panel: StyleRefinement::default()
                .rounded(px(6.))
                .border_1()
                .border_color(t.border)
                .bg(t.raised)
                .shadow_lg(),
            row: StyleRefinement::default()
                .text_color(t.text)
                .line_height(px(LINE)),
            selected: StyleRefinement::default()
                .bg(t.accent.opacity(ACCENT_SUBTLE))
                .text_color(t.accent_light),
            active: StyleRefinement::default().bg(t.hover),
            row_hover: Some(StyleRefinement::default().bg(t.hover)),
            ..Default::default()
        })
    }
    /// A select bound to the form value `key`.
    pub(crate) fn dropdown(
        &self,
        key: &str,
        label: &str,
        placeholder: &str,
        choices: Vec<Choice>,
        cx: &mut Context<Self>,
    ) -> SelectFlyout {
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

#[gpui::test]
fn log_source_select_wraps_commits_and_dismisses(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| s.navigate("Logs", cx));
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let trigger = cx.debug_bounds("select-log-source").unwrap();
    cx.simulate_click(trigger.center(), Default::default());
    cx.run_until_parked_with_frame();
    assert!(cx.debug_bounds("option-app").is_some());
    cx.simulate_keystrokes("up enter");
    app.read_with(cx, |s, _| {
        assert_eq!(s.view["source"], "app");
        assert!(s.view["dropdown"].is_null());
    });
    cx.simulate_keystrokes("down down enter");
    app.read_with(cx, |s, _| assert_eq!(s.view["source"], ""));
    for key in ["escape", "tab"] {
        cx.simulate_keystrokes("down");
        cx.run_until_parked_with_frame();
        assert!(cx.debug_bounds("option-rclone").is_some());
        cx.simulate_keystrokes(key);
        cx.run_until_parked_with_frame();
        app.read_with(cx, |s, _| assert!(s.view["dropdown"].is_null(), "{key}"));
    }
}

#[gpui::test]
fn long_windows_path_preserves_drive_selector_width(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.data["daemon"]["mode"] = json!("managed");
        s.data["daemon"]["hostPlatform"] = json!("win32");
        s.edit_panel("saveMountProfile", json!({}));
        cx.notify();
    });
    let mut width = |path: &str| {
        app.update(cx, |s, cx| {
            s.fields.insert("mountPoint".into(), path.into());
            cx.notify();
        });
        cx.update(|w, cx| w.draw(cx).clear(cx));
        cx.debug_bounds("select-driveLetter").unwrap().size.width
    };
    assert_eq!(
        width(r"C:\short"),
        width(r"C:\Users\Alice\Documents\CloudMounts\WorkVault\Archives\Projects")
    );
}
