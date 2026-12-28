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
        row()
            .id(id.into())
            .group(BUTTON_GROUP)
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(label)
            .justify_center()
            .flex_none()
            .rounded(px(6.))
            .cursor_pointer()
            .border_1()
            .focus_visible(move |s| s.shadow(ring))
            .on_click(cx.listener(move |s, _, _, cx| {
                action(s, cx);
                cx.notify()
            }))
    }
    pub(crate) fn button(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        primary: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        let label = label.into();
        let control = self.pressable(id, label.clone(), t.focus_ring(), cx, action);
        self.button_face(control, label, primary)
            .hover(move |s| s.bg(if primary { t.accent_hover() } else { t.hover }))
    }
    fn button_face<E: Styled + ParentElement + gpui::prelude::FluentBuilder>(
        &self,
        control: E,
        label: SharedString,
        primary: bool,
    ) -> E {
        let t = self.theme;
        control
            .h(px(32.))
            .px_3()
            .border_color(if primary { t.accent } else { t.border_strong })
            .bg(if primary { t.accent } else { t.input })
            .text_color(if primary { t.on_accent } else { t.text })
            .when(primary, |b| b.font_weight(FontWeight::SEMIBOLD))
            .when(!label.is_empty(), |b| b.child(label))
    }
    /// A button that dims, ignores clicks and leaves the tab order while `enabled` is false.
    pub(crate) fn button_when(
        &self,
        enabled: bool,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        primary: bool,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        if enabled {
            return self.button(id, label, primary, cx, action);
        }
        let label = label.into();
        let control = row()
            .id(id.into())
            .role(Role::Button)
            .aria_label(label.clone())
            .justify_center()
            .flex_none()
            .rounded(px(6.))
            .border_1()
            .opacity(DISABLED_OPACITY)
            .cursor_default();
        // The border blends over the faded fill, so only the fill draws a primary button.
        self.button_face(control, label, primary)
            .when(primary, |b| b.border_color(gpui::transparent_black()))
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
        self.pressable(id, label.into(), self.theme.focus_ring(), cx, action)
            .border_color(gpui::transparent_black())
            .bg(gpui::transparent_black())
            .text_color(tint.rest)
            .hover(move |s| s.bg(tint.fill).text_color(tint.hover))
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
        let control = if enabled {
            self.bare_button(id, label, tint, cx, action)
                .h(px(32.))
                .px_3()
        } else {
            self.button_when(false, id, "", false, cx, action)
                .aria_label(label)
                .border_color(gpui::transparent_black())
                .bg(gpui::transparent_black())
                .text_color(tint.rest)
        };
        control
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
