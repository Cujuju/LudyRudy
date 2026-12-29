//! The button family from components.css.
use super::*;

const ICON_BUTTON_SIZE: f32 = 36.;
// --color-red-subtle.
const RED_SUBTLE: f32 = 0.16;
/// Every [`Desktop::pressable`] is this hover group, so its icons can follow the pointer.
pub(crate) const BUTTON_GROUP: &str = "button";

/// The colors of a borderless button at rest and under the pointer.
#[derive(Clone, Copy)]
pub(crate) struct Tint {
    pub rest: Hsla,
    pub hover: Hsla,
    pub fill: Hsla,
}
impl Tint {
    fn apply(self, target: Stateful<Div>, enabled: bool) -> Stateful<Div> {
        target
            .border_color(gpui::transparent_black())
            .bg(gpui::transparent_black())
            .text_color(self.rest)
            .when(enabled, |b| {
                b.hover(move |s| s.bg(self.fill).text_color(self.hover))
            })
    }
    /// An icon that changes color with the button around it.
    pub(crate) fn icon(self, name: &str, size: f32) -> Svg {
        icon(name, size, self.rest).group_hover(BUTTON_GROUP, move |s| s.text_color(self.hover))
    }
}
impl Theme {
    /// `.button.quiet`
    pub(crate) fn quiet(self) -> Tint {
        Tint {
            rest: self.secondary,
            hover: self.text,
            fill: self.hover,
        }
    }
    /// `.icon-button`
    pub(crate) fn icon_tint(self) -> Tint {
        Tint {
            fill: self.input.opacity(NAV_HOVER_SHARE),
            ..self.quiet()
        }
    }
    /// `.danger-text` on a quiet or icon button: red-light at 82% over the secondary color.
    pub(crate) fn danger_tint(self) -> Tint {
        let rest = self.secondary.to_rgb();
        Tint {
            rest: rest.blend(self.red_light.opacity(0.82).into()).into(),
            hover: self.red_light,
            fill: self.red.opacity(RED_SUBTLE),
        }
    }
}

// AccessKit suppresses Invoke on buttons with selected state, even when false.
pub(crate) fn navigation_button(
    target: Stateful<Div>,
    label: impl Into<SharedString>,
    current: bool,
    active_count: usize,
) -> Stateful<Div> {
    let button = button_from(target, label).into_div();
    match (current, active_count) {
        (false, 0) => button,
        (true, 0) => button.aria_description("Current"),
        (false, n) => button.aria_description(format!("{n} active")),
        (true, n) => button.aria_description(format!("Current, {n} active")),
    }
}

impl Desktop {
    // Shared focus, keyboard and accessibility behaviour. Callers add one hover style.
    pub(crate) fn pressable(
        &self,
        id: impl Into<SharedString>,
        label: SharedString,
        ring: Vec<gpui::BoxShadow>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        self.pressable_when(true, id, label, ring, cx, action)
    }

    pub(super) fn pressable_when(
        &self,
        enabled: bool,
        id: impl Into<SharedString>,
        label: SharedString,
        ring: Vec<gpui::BoxShadow>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let target = row()
            .id(id.into())
            .justify_center()
            .flex_none()
            .rounded(px(6.))
            .border_1()
            .when(enabled, |d| {
                d.group(BUTTON_GROUP).focus_visible(move |s| s.shadow(ring))
            });
        button_from(target, label)
            .disabled(!enabled)
            .on_click(cx.listener(move |s, _, _, cx| {
                action(s, cx);
                cx.notify()
            }))
            .into_div()
            .when(!enabled, |d| d.opacity(DISABLED_OPACITY).cursor_default())
    }
    pub(crate) fn button(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        primary: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        self.button_when(true, id, label, primary, cx, action)
    }

    pub(crate) fn button_when(
        &self,
        enabled: bool,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        primary: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let label = label.into();
        self.pressable_when(enabled, id, label.clone(), t.focus_ring(), cx, action)
            .h(px(32.))
            .px_3()
            .border_color(if primary { t.accent } else { t.border_strong })
            .bg(if primary { t.accent } else { t.input })
            .text_color(if primary { t.on_accent } else { t.text })
            .when(primary, |b| b.font_weight(FontWeight::SEMIBOLD))
            // A faded primary border would blend over the fill.
            .when(primary && !enabled, |b| {
                b.border_color(gpui::transparent_black())
            })
            .when(enabled, |b| {
                b.hover(move |s| s.bg(if primary { t.accent_hover() } else { t.hover }))
            })
            .when(!label.is_empty(), |b| b.child(label))
    }

    /// A button without a border or fill until hovered. Color its icons with [`Tint::icon`].
    pub(crate) fn bare_button(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        tint: Tint,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let target = self.pressable(id, label.into(), self.theme.focus_ring(), cx, action);
        tint.apply(target, true)
    }
    /// `.button.quiet`
    pub(crate) fn quiet_button(
        &self,
        id: impl Into<SharedString>,
        icon_name: Option<&str>,
        label: &'static str,
        enabled: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let tint = self.theme.quiet();
        let target = self.pressable_when(
            enabled,
            id,
            label.into(),
            self.theme.focus_ring(),
            cx,
            action,
        );
        tint.apply(target, enabled)
            .h(px(32.))
            .px_3()
            .when_some(icon_name, |b, name| b.child(tint.icon(name, 14.)))
            .when(!label.is_empty(), |b| b.child(label))
    }

    pub(crate) fn icon_button(
        &self,
        id: impl Into<SharedString>,
        icon_name: &str,
        label: impl Into<SharedString>,
        primary: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let color = if primary {
            self.theme.on_accent
        } else {
            self.theme.text
        };
        self.button(id, label, primary, cx, action)
            .flex_row_reverse()
            .child(icon(icon_name, 14., color))
    }

    /// `.icon-button`
    pub(crate) fn icon_only(
        &self,
        id: impl Into<SharedString>,
        icon_name: &str,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        self.icon_sized(id, icon_name, 18., label, cx, action)
    }
    pub(crate) fn icon_sized(
        &self,
        id: impl Into<SharedString>,
        icon_name: &str,
        glyph: f32,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let tint = self.theme.icon_tint();
        self.bare_button(id, label, tint, cx, action)
            .size(px(ICON_BUTTON_SIZE))
            .child(tint.icon(icon_name, glyph))
    }
}
