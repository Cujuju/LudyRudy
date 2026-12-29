mod button;
mod dialog;
mod field;
pub(crate) use field::FieldEditor;
mod form;
mod select;
mod typography;
use super::*;
pub(crate) use button::{BUTTON_GROUP, Tint, navigation_button};
pub(crate) use cujuju_ui::controls::{ScrollArea as Scroll, button_from};
pub(crate) use form::{
    ACCENT_BORDER, ACCENT_SUBTLE, AMBER_BORDER, AMBER_SUBTLE, Addon, GREEN_BORDER, GREEN_SUBTLE,
    INNER_HEIGHT, LINE, line, sentence,
};
pub(crate) use select::{Choice, Chosen};
pub(crate) const MONO: &str = if cfg!(windows) {
    "Consolas"
} else if cfg!(target_os = "macos") {
    // SF Mono as CSS ui-monospace finds it. macOS does not install a family named "SF Mono".
    ".AppleSystemUIFontMonospaced"
} else {
    "Liberation Mono"
};
pub(crate) use typography::{
    display_text, panel_heading, section_heading, settings_heading, sidebar_group, title,
};
// tokens.css values shared by controls.
pub(crate) const TOGGLE_HEIGHT: f32 = 20.;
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
    let path = path.to_owned();
    img(gpui::ImageSource::Custom(Arc::new(move |_, cx| {
        assets::rasterize_asset(&cx.svg_renderer(), &path, width, height, scale, contain).map(Ok)
    })))
    .w(px(width))
    .h(px(height))
}
pub(crate) fn provider(name: &str, size: f32, scale: f32) -> Img {
    asset_img(&format!("{name}.svg"), size, size, scale, true).flex_none()
}
pub(crate) fn art(data: String, width: f32, height: f32, scale: f32) -> Img {
    img(gpui::ImageSource::Custom(Arc::new(move |_, cx| {
        assets::rasterize_bytes(
            &cx.svg_renderer(),
            data.as_bytes(),
            width,
            height,
            scale,
            false,
        )
        .map(Ok)
    })))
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
        } else if self.view["catalog"] == true {
            self.close_catalog()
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
    // Electron `.banner`: amber notice, or red feedback for errors.
    pub(crate) fn banner(&self, message: impl Into<SharedString>, error: bool) -> Div {
        self.banner_frame(error).child(message.into())
    }
    pub(crate) fn banner_frame(&self, error: bool) -> Div {
        let t = self.theme;
        let (tone, border, fill) = if error {
            (t.red, 0.45, 0.16)
        } else {
            (t.amber, AMBER_BORDER, AMBER_SUBTLE)
        };
        div()
            .rounded(px(4.))
            .px_3()
            .py_2()
            .border_1()
            .border_color(tone.opacity(border))
            .bg(tone.opacity(fill))
            .when(error, |d| d.text_color(t.red_light))
    }
}
