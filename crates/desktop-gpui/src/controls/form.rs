//! Form controls shared by drawers and Settings, matching the renderer's forms.css and components.css.
use super::*;

pub(crate) const CONTROL_HEIGHT: f32 = 32.;
// --control-inner-height: the content height inside a bordered wrapper.
const INNER_HEIGHT: f32 = CONTROL_HEIGHT - 2.;
const FIELD_GAP: f32 = 6.;
// `small`: the browser's "smaller" step from the 13px body size.
const HINT_SIZE: f32 = 13. / 1.2;
const FOCUS_WIDTH: f32 = 2.;
// GPUI rounds a line box down, while Chromium keeps the fractional height.
pub(crate) const LINE: f32 = 19.5;

/// One line of text in a box exactly `height` tall.
///
/// GPUI rounds every authored length to a device pixel but leaves proportional ones alone, so a
/// strut with an aspect ratio is what holds a fractional height.
pub(crate) fn line(height: f32, text: impl IntoElement) -> Div {
    let strut = div().w_px().aspect_ratio(1. / height);
    div()
        .grid()
        .grid_cols(1)
        .child(strut.col_start(1).row_start(1))
        .child(div().col_start(1).row_start(1).min_w_0().child(text))
}
// --color-accent-subtle and --color-accent-border.
pub(crate) const ACCENT_SUBTLE: f32 = 0.14;
pub(crate) const ACCENT_BORDER: f32 = 0.52;
// --color-green-subtle and --color-green-border.
pub(crate) const GREEN_SUBTLE: f32 = 0.12;
pub(crate) const GREEN_BORDER: f32 = 0.38;
// --color-amber-subtle and --color-amber-border.
pub(crate) const AMBER_SUBTLE: f32 = 0.13;
pub(crate) const AMBER_BORDER: f32 = 0.38;

/// A trailing button inside an [`Desktop::input_group`].
pub(crate) struct Addon {
    pub id: SharedString,
    pub label: SharedString,
    pub text: Option<&'static str>,
    pub icon: Option<&'static str>,
    pub primary: bool,
    pub enabled: bool,
}
impl Addon {
    pub(crate) fn new(id: impl Into<SharedString>, label: impl Into<SharedString>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            text: None,
            icon: None,
            primary: false,
            enabled: true,
        }
    }
    pub(crate) fn text(mut self, text: &'static str) -> Self {
        self.text = Some(text);
        self
    }
    pub(crate) fn icon(mut self, icon: &'static str) -> Self {
        self.icon = Some(icon);
        self
    }
    pub(crate) fn primary(mut self) -> Self {
        self.primary = true;
        self
    }
    pub(crate) fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }
}

pub(crate) fn sentence(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().to_string() + chars.as_str()
    })
}

/// The quiet `:focus-within` outline of input groups and search fields.
pub(super) fn group_focus<E: Styled>(control: E, t: Theme) -> E {
    control
        .border_color(t.accent.opacity(ACCENT_BORDER))
        .shadow(vec![
            gpui::BoxShadow::new(px(0.), px(0.), t.accent.opacity(ACCENT_SUBTLE))
                .spread_radius(px(FOCUS_WIDTH)),
        ])
}

impl Desktop {
    /// A vertical scroll container with the app's scrollbar.
    pub(crate) fn scroll(&self, container: Stateful<Div>) -> Scroll {
        Scroll::new(container, gpui::Axis::Vertical, self.theme)
    }
    /// Body-size secondary copy (`p.secondary`).
    pub(crate) fn secondary(&self, text: impl Into<SharedString>) -> Div {
        line(LINE, text.into()).text_color(self.theme.secondary)
    }
    /// `small.field-hint` under a control.
    pub(crate) fn hint(&self, text: impl Into<SharedString>) -> Div {
        line(HINT_SIZE * 1.5, text.into())
            .text_size(px(HINT_SIZE))
            .line_height(relative(1.5))
            .text_color(self.theme.soft)
    }
    pub(crate) fn form_field(&self, label: impl Into<SharedString>) -> Div {
        col()
            .gap(px(FIELD_GAP))
            .min_w_0()
            .child(line(LINE, label.into()))
    }
    pub(crate) fn labeled(
        &self,
        key: &str,
        label: &'static str,
        placeholder: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        self.form_field(label)
            .child(self.field(key, placeholder, false, cx).aria_label(label))
    }
    pub(crate) fn read_only(&self, value: &str) -> Div {
        let t = self.theme;
        row()
            .h(px(CONTROL_HEIGHT))
            .px_3()
            .rounded(px(6.))
            .border_1()
            .border_color(t.border_strong)
            .bg(t.input)
            .child(div().min_w_0().truncate().child(value.to_owned()))
    }
    /// One bordered control around a borderless field. Add trailing buttons with [`Self::addon`].
    pub(crate) fn input_group(&self, key: &str, input: Stateful<Div>) -> Div {
        let t = self.theme;
        let focused = self.active_field.as_deref() == Some(key);
        div()
            .flex()
            .items_stretch()
            .min_w_0()
            .h(px(CONTROL_HEIGHT))
            .rounded(px(6.))
            .border_1()
            .border_color(t.border_strong)
            .bg(t.input)
            .overflow_hidden()
            .when(focused, |d| group_focus(d, t))
            .child(
                input
                    .min_h(px(INNER_HEIGHT))
                    .border_0()
                    .rounded_none()
                    .bg(gpui::transparent_black())
                    .shadow(Vec::new()),
            )
    }
    pub(crate) fn addon(
        &self,
        addon: Addon,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let Addon {
            id,
            label,
            text,
            icon: glyph,
            primary,
            enabled,
        } = addon;
        let ink = if primary { t.on_accent } else { t.text };
        self.pressable(id, label, t.inner_focus_ring(), cx, move |s, cx| {
            if enabled {
                action(s, cx)
            }
        })
        .rounded_none()
        .border_0()
        .border_l_1()
        .border_color(t.border)
        .px_3()
        .bg(if primary { t.accent } else { t.raised })
        .text_color(ink)
        .when(primary, |d| d.font_weight(FontWeight::SEMIBOLD))
        .when(enabled, |d| {
            d.hover(move |d| d.bg(if primary { t.accent_hover() } else { t.hover }))
        })
        .when(!enabled, |d| {
            d.opacity(DISABLED_OPACITY).cursor_default().tab_stop(false)
        })
        .when_some(glyph, |d, name| d.child(icon(name, 14., ink)))
        .when_some(text, |d, text| d.child(text))
    }
    /// `.text-button`: an accent label without a border or fill.
    pub(crate) fn text_button(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let label = label.into();
        self.pressable(id, label.clone(), t.focus_ring(), cx, action)
            .rounded_none()
            .border_0()
            .text_color(t.accent_light)
            .hover(|d| d.underline())
            .when(!label.is_empty(), |d| d.child(label))
    }
    /// `.section-header` on a panel. Append trailing controls as children.
    pub(crate) fn section_header(&self, label: &'static str) -> Div {
        row()
            .justify_between()
            .min_h(px(36.))
            .py_1()
            .gap_3()
            .flex_none()
            .px_4()
            .border_b_1()
            .border_color(self.theme.border)
            .child(panel_heading(label).flex_none())
    }
    /// `.input-inline-btn`: a borderless icon inside the field.
    pub(crate) fn inline_button(
        &self,
        id: impl Into<SharedString>,
        glyph: &str,
        size: f32,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let tint = t.icon_tint();
        self.pressable(id, label.into(), t.inner_focus_ring(), cx, action)
            .rounded_none()
            .border_0()
            .w(px(CONTROL_HEIGHT))
            .hover(move |d| d.bg(tint.fill))
            .child(tint.icon(glyph, size))
    }
    /// A password input with a reveal toggle, inside an input group.
    pub(crate) fn secret_group(
        &self,
        key: &str,
        label: &str,
        placeholder: &str,
        cx: &mut Context<Self>,
    ) -> Div {
        let revealed = self.view["revealed"][key] == true;
        let id = key.to_owned();
        let input = self
            .field(key, placeholder, !revealed, cx)
            .aria_label(label.to_owned());
        self.input_group(key, input).child(self.inline_button(
            format!("reveal-{key}"),
            if revealed { "eye-off" } else { "eye" },
            15.,
            format!(
                "{} {}",
                if revealed { "Hide" } else { "Show" },
                label.to_lowercase()
            ),
            cx,
            move |s, _| {
                if !s.view["revealed"].is_object() {
                    s.view["revealed"] = json!({});
                }
                s.view["revealed"][&id] = json!(!revealed);
            },
        ))
    }
    pub(crate) fn toggle_row(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        checked: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let (id, label) = (id.into(), label.into());
        let action = std::rc::Rc::new(action);
        let from_label = action.clone();
        row()
            .id(SharedString::from(format!("{id}-row")))
            .gap_4()
            .justify_between()
            .min_h(px(TOGGLE_HEIGHT))
            .child(label.clone())
            .child(
                self.toggle(id, label, checked)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        action(s, cx);
                        cx.stop_propagation();
                        cx.notify()
                    })),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                from_label(s, cx);
                cx.notify()
            }))
    }
    pub(crate) fn switch(
        &self,
        key: impl Into<String>,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let key = key.into();
        let enabled = self.value(&key) == "true";
        self.toggle_row(format!("switch-{key}"), label, enabled, cx, move |s, _| {
            s.fields.insert(key.clone(), (!enabled).to_string());
        })
    }
    pub(crate) fn toggle(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        checked: bool,
    ) -> Stateful<Div> {
        let t = self.theme;
        row()
            .id(id.into())
            .role(Role::Switch)
            .aria_label(label)
            .aria_toggled(checked.into())
            .focusable()
            .tab_stop(true)
            .cursor_pointer()
            .flex_none()
            .w(px(34.))
            .h(px(TOGGLE_HEIGHT))
            .rounded_full()
            .border_1()
            .border_color(t.border_strong)
            .p(px(2.))
            .bg(t.input)
            .focus_visible(move |d| d.shadow(t.focus_ring()))
            .when(checked, |d| {
                d.justify_end()
                    .bg(t.accent.opacity(ACCENT_SUBTLE))
                    .border_color(t.accent.opacity(ACCENT_BORDER))
            })
            .child(div().size(px(14.)).rounded_full().bg(if checked {
                t.accent_light
            } else {
                t.secondary
            }))
    }
    pub(crate) fn choices(
        &self,
        key: &'static str,
        options: &'static [&'static str],
        cx: &mut Context<Self>,
    ) -> Div {
        self.segments().children(options.iter().copied().map(|o| {
            self.segment(
                format!("choice-{key}-{o}"),
                sentence(o),
                self.value(key) == o,
                cx,
                move |s, _| {
                    s.fields.insert(key.into(), o.into());
                },
            )
        }))
    }
    pub(crate) fn chip(&self, label: impl Into<SharedString>) -> Div {
        let t = self.theme;
        div()
            .flex_none()
            .px_2()
            .py(px(2.))
            .rounded(px(4.))
            .border_1()
            .border_color(t.border)
            .bg(t.raised)
            .text_color(t.secondary)
            .text_size(px(11.))
            .line_height(px(16.5))
            .child(label.into())
    }
    /// `.chip.encrypted` when `on`, otherwise a plain chip.
    pub(crate) fn accent_chip(&self, label: impl Into<SharedString>, on: bool) -> Div {
        let t = self.theme;
        self.chip(label).when(on, |d| {
            d.bg(t.accent.opacity(ACCENT_SUBTLE))
                .border_color(t.accent.opacity(ACCENT_BORDER))
                .text_color(t.accent_light)
        })
    }
    /// `.auth-panel`, `.config-step` and `.advanced`.
    pub(crate) fn sunken_panel(&self) -> Div {
        col()
            .p_3()
            .border_1()
            .border_color(self.theme.border)
            .rounded(px(6.))
            .bg(self.theme.sunken)
    }
    /// `details.advanced`: a sunken panel whose summary shows or hides the body.
    pub(crate) fn disclosure(
        &self,
        key: &'static str,
        label: &'static str,
        cx: &mut Context<Self>,
        body: impl FnOnce(&mut Context<Self>) -> Div,
    ) -> Div {
        let t = self.theme;
        let open = self.view["details"][key] == true;
        let summary = self
            .pressable(
                format!("details-{key}"),
                label.into(),
                t.focus_ring(),
                cx,
                move |s, _| {
                    if !s.view["details"].is_object() {
                        s.view["details"] = json!({});
                    }
                    s.view["details"][key] = json!(!open);
                },
            )
            .aria_expanded(open)
            .border_0()
            .justify_start()
            .gap(px(FIELD_GAP))
            .child(icon(
                if open {
                    "disclosure-open"
                } else {
                    "disclosure-closed"
                },
                8.,
                t.text,
            ))
            .child(label);
        self.sunken_panel()
            .gap_2()
            .child(summary)
            .when(open, |d| d.child(body(cx)))
    }
}
