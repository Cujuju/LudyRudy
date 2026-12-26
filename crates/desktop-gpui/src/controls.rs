mod field;
mod typography;
use super::*;
pub(crate) use field::Selection;
pub(crate) const MONO: &str = if cfg!(windows) {
    "Consolas"
} else if cfg!(target_os = "macos") {
    "SF Mono"
} else {
    "Liberation Mono"
};
pub(crate) use typography::{
    display_text, section_heading, settings_heading, sidebar_group, title,
};
// tokens.css values shared by controls.
const DRAWER_WIDTH: f32 = 530.;
const ICON_BUTTON_SIZE: f32 = 36.;
// --color-nav-hover: surface-input at 45%.
pub(crate) const NAV_HOVER_SHARE: f32 = 0.45;
// --opacity-disabled.
pub(crate) const DISABLED_OPACITY: f32 = 0.55;
pub(crate) fn row() -> Div {
    div().flex().items_center().gap(px(8.))
}
pub(crate) fn col() -> Div {
    div().flex().flex_col().gap(px(12.))
}
pub(crate) fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
pub(crate) fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(crate) fn bytes(mut n: f64) -> String {
    if !n.is_finite() || n < 0. {
        return "—".into();
    }
    let units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
    let mut i = 0;
    while n >= 1024. && i + 1 < units.len() {
        n /= 1024.;
        i += 1;
    }
    let n = format!("{n:.1}");
    format!("{} {}", n.trim_end_matches(".0"), units[i])
}
pub(crate) fn icon(name: &str, size: f32, color: Hsla) -> Svg {
    svg()
        .path(name.to_owned())
        .size(px(size))
        .flex_none()
        .text_color(color)
}
pub(crate) fn asset_img(path: &str, width: f32, height: f32, scale: f32, contain: bool) -> Img {
    let source = match assets::rasterize_asset(path, width, height, scale, contain) {
        Some(image) => gpui::ImageSource::Render(image),
        None => gpui::ImageSource::from(path.to_owned()),
    };
    img(source).w(px(width)).h(px(height))
}
pub(crate) fn provider(name: &str, size: f32, scale: f32) -> Img {
    asset_img(&format!("{name}.svg"), size, size, scale, true).flex_none()
}
pub(crate) fn art(data: String, width: f32, height: f32, scale: f32) -> Img {
    let source = match assets::rasterize_bytes(data.as_bytes(), width, height, scale, false) {
        Some(image) => gpui::ImageSource::Render(image),
        None => gpui::ImageSource::Image(Arc::new(gpui::Image::from_bytes(
            gpui::ImageFormat::Svg,
            data.into_bytes(),
        ))),
    };
    img(source)
}
pub(crate) fn hex(color: Hsla) -> String {
    format!("#{:06x}", u32::from(gpui::Rgba::from(color)) >> 8)
}
pub(crate) fn drive(color: Hsla, size: f32, t: Theme, scale: f32) -> AnyElement {
    let led = hex(if color == t.secondary {
        t.secondary
    } else {
        t.green
    });
    let color = hex(color);
    let input = hex(t.input);
    let edge = hex(t.secondary);
    let face = hex(t.border_strong);
    let bg = hex(t.background);
    let text = hex(t.text);
    let height = (size * 70. / 80.).round();
    art(format!(r##"<svg xmlns="http://www.w3.org/2000/svg" width="80" height="70" viewBox="0 0 80 70">
    <defs><linearGradient id="top" x2="0" y2="1"><stop stop-color="{color}"/><stop offset="1" stop-color="{input}"/></linearGradient>
    <linearGradient id="face" x2="0" y2="1"><stop stop-color="{face}"/><stop offset="1" stop-color="{bg}"/></linearGradient></defs>
    <path d="M4 43 14 14Q16 8 23 8H57Q64 8 66 14L76 43Z" fill="url(#top)" stroke="{edge}"/>
    <rect x="4" y="36" width="72" height="24" rx="8" fill="url(#face)" stroke="{edge}" stroke-width="2"/>
    <path d="M16 48H41" stroke="{bg}" stroke-width="4" stroke-linecap="round"/>
    <circle cx="62" cy="48" r="3" fill="{led}"/><path d="M32 23h16" stroke="{text}" opacity=".6" stroke-width="2.5" stroke-linecap="round"/></svg>"##), size, height, scale)
    .w(px(size)).h(px(height)).flex_none().into_any_element()
}

impl Desktop {
    pub(crate) fn dismiss_top(&mut self) {
        if self.view["record"]["picker"].is_object() {
            self.close_picker()
        } else {
            self.dismiss()
        }
    }
    pub(crate) fn card(&self) -> Div {
        div()
            .flex()
            .flex_col()
            .min_w_0()
            .rounded(px(10.))
            .border_1()
            .border_color(self.theme.border)
            .bg(self.theme.surface)
    }
    // Shared focus, keyboard and accessibility behaviour. Callers add one hover style.
    fn pressable(
        &self,
        id: impl Into<SharedString>,
        label: SharedString,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        row()
            .id(id.into())
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(label)
            .justify_center()
            .flex_none()
            .rounded(px(6.))
            .cursor_pointer()
            .border_1()
            .focus_visible(move |s| s.shadow(t.focus_ring()))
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
        self.pressable(id, label.clone(), cx, action)
            .h(px(32.))
            .px_3()
            .border_color(if primary { t.accent } else { t.border_strong })
            .bg(if primary { t.accent } else { t.input })
            .text_color(if primary { t.on_accent } else { t.text })
            .when(primary, |s| s.font_weight(FontWeight::SEMIBOLD))
            .hover(move |s| {
                s.bg(if primary {
                    Hsla::from(t.accent.to_rgb().blend(t.text.opacity(0.1).into()))
                } else {
                    t.hover
                })
            })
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

    // Electron `.icon-button`: transparent, secondary glyph, nav-hover fill on hover.
    pub(crate) fn icon_only(
        &self,
        id: impl Into<SharedString>,
        icon_name: &str,
        label: impl Into<SharedString>,
        cx: &mut Context<Self>,
        action: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> Stateful<Div> {
        let t = self.theme;
        self.pressable(id, label.into(), cx, action)
            .size(px(ICON_BUTTON_SIZE))
            .border_color(gpui::transparent_black())
            .bg(gpui::transparent_black())
            .hover(move |s| s.bg(t.input.opacity(NAV_HOVER_SHARE)))
            .child(icon(icon_name, 18., t.secondary))
    }

    // Electron `.banner`: amber notice, or red feedback for errors.
    pub(crate) fn banner(&self, message: impl Into<SharedString>, error: bool) -> Div {
        let t = self.theme;
        let (tone, border, fill) = if error {
            (t.red, 0.45, 0.16)
        } else {
            (t.amber, 0.38, 0.13)
        };
        div()
            .rounded(px(4.))
            .px_3()
            .py_2()
            .border_1()
            .border_color(tone.opacity(border))
            .bg(tone.opacity(fill))
            .when(error, |d| d.text_color(t.red_light))
            .child(message.into())
    }

    pub(crate) fn drawer(
        &self,
        title: &str,
        body: AnyElement,
        footer: AnyElement,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let t = self.theme;
        let busy = self.panel.is_some_and(|p| self.pending.contains(p));
        div()
            .id("scrim")
            .absolute()
            .inset_0()
            .occlude()
            .flex()
            .justify_end()
            .p_3()
            .bg(t.sunken.opacity(0.78))
            .on_click(cx.listener(move |s, _, _, cx| {
                if !busy {
                    s.dismiss_top();
                    cx.notify()
                }
            }))
            .child(
                self.card()
                    .id("drawer")
                    .track_focus(&self.drawer_focus)
                    .tab_group()
                    .tab_stop(false)
                    .role(Role::Dialog)
                    .aria_label(title.to_owned())
                    .w(px(DRAWER_WIDTH))
                    .max_w(relative(1.))
                    .bg(t.raised)
                    .border_color(t.border_strong)
                    .on_click(|_, _, cx| cx.stop_propagation())
                    .child(
                        row()
                            .px_5()
                            .py_4()
                            .items_start()
                            .justify_between()
                            .border_b_1()
                            .border_color(t.border)
                            .child(
                                div()
                                    .text_size(px(19.))
                                    .font_weight(FontWeight::BOLD)
                                    .child(title.to_owned()),
                            )
                            .child(
                                self.icon_only(
                                    "close-drawer",
                                    "x",
                                    "Close drawer",
                                    cx,
                                    move |s, _| {
                                        if !busy {
                                            s.dismiss_top()
                                        }
                                    },
                                )
                                .when(busy, |b| b.opacity(DISABLED_OPACITY)),
                            ),
                    )
                    .child(
                        div()
                            .id("drawer-body")
                            .flex_1()
                            .min_h_0()
                            .overflow_y_scroll()
                            .px_5()
                            .py_4()
                            .child(body),
                    )
                    .when_some(self.error.clone(), |d, e| {
                        d.child(div().px_5().pb_3().child(self.banner(e, true)))
                    })
                    .child(
                        div()
                            .mx_5()
                            .pt_3()
                            .pb_4()
                            .border_t_1()
                            .border_color(t.border)
                            .child(footer),
                    )
                    .child(
                        div()
                            .id("drawer-end")
                            .track_focus(&self.drawer_end)
                            .tab_stop(false),
                    ),
            )
            .into_any_element()
    }
}
