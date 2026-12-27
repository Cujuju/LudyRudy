use gpui::{Hsla, rgba};
#[derive(Clone, Copy)]
pub struct Theme {
    pub id: &'static str,
    pub label: &'static str,
    pub light: bool,
    pub background: Hsla,
    pub sunken: Hsla,
    pub surface: Hsla,
    pub raised: Hsla,
    pub input: Hsla,
    pub hover: Hsla,
    pub border: Hsla,
    pub border_strong: Hsla,
    pub text: Hsla,
    pub soft: Hsla,
    pub secondary: Hsla,
    pub muted: Hsla,
    pub disabled: Hsla,
    pub accent: Hsla,
    pub accent_light: Hsla,
    pub on_accent: Hsla,
    pub green: Hsla,
    pub amber: Hsla,
    pub red: Hsla,
    pub red_light: Hsla,
}
impl Theme {
    // Match Chromium's 8-bit premultiplied source-over for fills on the opaque page.
    pub fn page_fill(self, tint: Hsla) -> Hsla {
        let base = self.background.to_rgb();
        let ink = tint.to_rgb();
        let remaining = 255. - (ink.a * 255.).round();
        let channel = |src: f32, dst: f32| {
            ((src * ink.a * 255.).round() + (dst * remaining).round()).min(255.) / 255.
        };
        gpui::Rgba {
            r: channel(ink.r, base.r),
            g: channel(ink.g, base.g),
            b: channel(ink.b, base.b),
            a: 1.,
        }
        .into()
    }
    pub fn accent_text(self) -> Hsla {
        self.text
            .to_rgb()
            .blend(self.accent_light.opacity(0.66).into())
            .into()
    }
    /// `.button.primary:hover`: accent at 90% over the text color.
    pub fn accent_hover(self) -> Hsla {
        self.accent
            .to_rgb()
            .blend(self.text.opacity(0.1).into())
            .into()
    }
    /// The 2px `:focus-visible` outline at a 2px offset, for controls on a surface-colored card.
    pub fn focus_ring(self) -> Vec<gpui::BoxShadow> {
        self.focus_ring_on(self.surface)
    }
    /// GPUI fills a drop shadow under the control, so `behind` repaints the gap and any transparent fill.
    pub fn focus_ring_on(self, behind: Hsla) -> Vec<gpui::BoxShadow> {
        let layer = |color, spread| {
            gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), color).spread_radius(gpui::px(spread))
        };
        vec![layer(self.accent_light, 4.), layer(behind, 2.)]
    }
    /// A ring drawn inside the control, for controls whose parent clips its overflow.
    pub fn inner_focus_ring(self) -> Vec<gpui::BoxShadow> {
        vec![
            gpui::BoxShadow::new(gpui::px(0.), gpui::px(0.), self.accent_light)
                .spread_radius(gpui::px(2.))
                .inset(),
        ]
    }
    pub fn resolve(choice: &str, light: bool) -> Self {
        let selected = if choice == "system" {
            if light { "light" } else { "dark" }
        } else {
            choice
        };
        let themes = Self::all();
        themes
            .iter()
            .find(|t| t.id == selected)
            .copied()
            .unwrap_or(themes[0])
    }
    pub fn all() -> [Self; 10] {
        let theme = |id, label, light, colors: [u32; 20]| {
            let [
                background,
                sunken,
                surface,
                raised,
                input,
                hover,
                border,
                border_strong,
                text,
                soft,
                secondary,
                muted,
                disabled,
                accent,
                accent_light,
                on_accent,
                green,
                amber,
                red,
                red_light,
            ] = colors.map(|c| Hsla::from(rgba(c)));
            Self {
                id,
                label,
                light,
                background,
                sunken,
                surface,
                raised,
                input,
                hover,
                border,
                border_strong,
                text,
                soft,
                secondary,
                muted,
                disabled,
                accent,
                accent_light,
                on_accent,
                green,
                amber,
                red,
                red_light,
            }
        };
        [
            theme(
                "dark",
                "Midnight",
                false,
                [
                    0x0a0f1cff, 0x0f172aff, 0x16213eff, 0x1e293bff, 0x252d3fff, 0x2d3548ff,
                    0xffffff1a, 0x475569ff, 0xe2e8f0ff, 0xcbd5e1ff, 0x94a3b8ff, 0x64748bff,
                    0x475569ff, 0x6366f1ff, 0x818cf8ff, 0xffffffff, 0x10b981ff, 0xf59e0bff,
                    0xef4444ff, 0xfca5a5ff,
                ],
            ),
            theme(
                "tonal",
                "Tonal",
                false,
                [
                    0x0d0d0dff, 0x070707ff, 0x12151cff, 0x181c26ff, 0x1e2334ff, 0x262c40ff,
                    0xffffff14, 0x3b4256ff, 0xe4e7eeff, 0xc9cedeff, 0x8f97abff, 0x5f677bff,
                    0x434a5cff, 0x6366f1ff, 0x818cf8ff, 0xffffffff, 0x10b981ff, 0xf59e0bff,
                    0xef4444ff, 0xfca5a5ff,
                ],
            ),
            theme(
                "oled",
                "OLED Black",
                false,
                [
                    0x000000ff, 0x000000ff, 0x0b0b0dff, 0x141417ff, 0x1a1a1fff, 0x232329ff,
                    0xffffff17, 0x3f3f46ff, 0xe4e4e7ff, 0xd4d4d8ff, 0xa1a1aaff, 0x71717aff,
                    0x52525bff, 0x6366f1ff, 0x818cf8ff, 0xffffffff, 0x22c55eff, 0xf59e0bff,
                    0xef4444ff, 0xfca5a5ff,
                ],
            ),
            theme(
                "nord",
                "Nord",
                false,
                [
                    0x242933ff, 0x2a303cff, 0x2e3440ff, 0x3b4252ff, 0x434c5eff, 0x4c566aff,
                    0xd8dee91a, 0x4c566aff, 0xeceff4ff, 0xd8dee9ff, 0x9aa5b8ff, 0x6f7a8eff,
                    0x4c566aff, 0x88c0d0ff, 0x8fbcbbff, 0x2e3440ff, 0xa3be8cff, 0xebcb8bff,
                    0xbf616aff, 0xd8838bff,
                ],
            ),
            theme(
                "dracula",
                "Dracula",
                false,
                [
                    0x191a21ff, 0x1e1f29ff, 0x282a36ff, 0x2f3241ff, 0x343746ff, 0x44475aff,
                    0xf8f8f21a, 0x6272a4ff, 0xf8f8f2ff, 0xe6e6e0ff, 0xa9b1d6ff, 0x6272a4ff,
                    0x4d5470ff, 0xbd93f9ff, 0xcaa9faff, 0x191a21ff, 0x50fa7bff, 0xffb86cff,
                    0xff5555ff, 0xff6e6eff,
                ],
            ),
            theme(
                "mocha",
                "Catppuccin Mocha",
                false,
                [
                    0x11111bff, 0x181825ff, 0x1e1e2eff, 0x2a2b3cff, 0x313244ff, 0x45475aff,
                    0xcdd6f41a, 0x585b70ff, 0xcdd6f4ff, 0xbac2deff, 0xa6adc8ff, 0x7f849cff,
                    0x585b70ff, 0xcba6f7ff, 0xb4befeff, 0x11111bff, 0xa6e3a1ff, 0xf9e2afff,
                    0xf38ba8ff, 0xeba0acff,
                ],
            ),
            theme(
                "solarized-dark",
                "Solarized Dark",
                false,
                [
                    0x00212bff, 0x002731ff, 0x002b36ff, 0x073642ff, 0x0a3d4aff, 0x124956ff,
                    0x93a1a126, 0x586e75ff, 0xeee8d5ff, 0x93a1a1ff, 0x839496ff, 0x657b83ff,
                    0x586e75ff, 0x268bd2ff, 0x4ba3e3ff, 0xfdf6e3ff, 0x859900ff, 0xb58900ff,
                    0xdc322fff, 0xe9706bff,
                ],
            ),
            theme(
                "light",
                "Light",
                true,
                [
                    0xeef1f6ff, 0xe4e8efff, 0xffffffff, 0xf6f8fbff, 0xe2e7efff, 0xd6dce6ff,
                    0x0f172a1f, 0x94a3b8ff, 0x0f172aff, 0x1e293bff, 0x475569ff, 0x64748bff,
                    0x94a3b8ff, 0x4f46e5ff, 0x4f46e5ff, 0xffffffff, 0x059669ff, 0xd97706ff,
                    0xdc2626ff, 0xb91c1cff,
                ],
            ),
            theme(
                "latte",
                "Catppuccin Latte",
                true,
                [
                    0xe6e9efff, 0xdce0e8ff, 0xeff1f5ff, 0xf5f6f9ff, 0xd5d9e2ff, 0xccd0daff,
                    0x4c4f6924, 0x9ca0b0ff, 0x4c4f69ff, 0x5c5f77ff, 0x6c6f85ff, 0x8c8fa1ff,
                    0xacb0beff, 0x8839efff, 0x8839efff, 0xffffffff, 0x40a02bff, 0xdf8e1dff,
                    0xd20f39ff, 0xd20f39ff,
                ],
            ),
            theme(
                "solarized-light",
                "Solarized Light",
                true,
                [
                    0xeee8d5ff, 0xe6dfc8ff, 0xfdf6e3ff, 0xf7f0dcff, 0xe2dac2ff, 0xd9d0b5ff,
                    0x586e752e, 0x93a1a1ff, 0x073642ff, 0x586e75ff, 0x657b83ff, 0x839496ff,
                    0x93a1a1ff, 0x268bd2ff, 0x268bd2ff, 0xfdf6e3ff, 0x859900ff, 0xb58900ff,
                    0xdc322fff, 0xdc322fff,
                ],
            ),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `#rrggbb` or `rgba(r, g, b, a)` as 8-bit channels.
    fn channels(css: &str) -> [u8; 4] {
        if let Some(hex) = css.strip_prefix('#') {
            let value = u32::from_str_radix(hex, 16).unwrap();
            return (value << 8 | 0xff).to_be_bytes();
        }
        let parts: Vec<f32> = css
            .trim_start_matches("rgba(")
            .trim_end_matches(')')
            .split(',')
            .map(|v| v.trim().parse().unwrap())
            .collect();
        let alpha = (parts[3] * 255.).round();
        [parts[0] as u8, parts[1] as u8, parts[2] as u8, alpha as u8]
    }

    #[test]
    fn themes_match_the_renderer_palettes() {
        let source = include_str!("../../../src/shared/themes.ts");
        let blocks: Vec<_> = source.split("id: '").skip(1).collect();
        let themes = Theme::all();
        assert_eq!(blocks.len(), themes.len());
        for t in themes {
            let block = blocks
                .iter()
                .find(|b| b.starts_with(&format!("{}'", t.id)))
                .unwrap();
            assert!(block.contains(&format!("label: '{}'", t.label)));
            assert_eq!(t.light, block.contains("scheme: 'light'"));
            for (key, color) in [
                ("background", t.background),
                ("sunken", t.sunken),
                ("surface", t.surface),
                ("raised", t.raised),
                ("input", t.input),
                ("hover", t.hover),
                ("border", t.border),
                ("borderStrong", t.border_strong),
                ("text", t.text),
                ("soft", t.soft),
                ("secondary", t.secondary),
                ("muted", t.muted),
                ("disabled", t.disabled),
                ("accent", t.accent),
                ("accentLight", t.accent_light),
                ("onAccent", t.on_accent),
                ("green", t.green),
                ("amber", t.amber),
                ("red", t.red),
                ("redLight", t.red_light),
            ] {
                let (_, value) = block.split_once(&format!(" {key}: '")).unwrap();
                let expected = channels(value.split('\'').next().unwrap());
                let color = gpui::Rgba::from(color);
                let actual = [color.r, color.g, color.b, color.a].map(|c| (c * 255.).round() as u8);
                assert_eq!(actual, expected, "{} {key}", t.id);
            }
        }
    }
}
