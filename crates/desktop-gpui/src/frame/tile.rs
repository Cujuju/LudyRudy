use super::*;
use gpui::BoxShadow;
use std::sync::LazyLock;

const TILE_SIZE: f32 = 26.;
const NEON_SIZE: f32 = 18.;
const GLASS_SIZE: f32 = 16.;

struct Halo {
    mask: String,
    size: f32,
}

impl Halo {
    fn new(source: &str, glyph: f32, blur: f32) -> Self {
        // Leave three standard deviations for the drop shadow on each side.
        let pad = blur * 3.;
        let size = glyph + 2. * pad;
        let shape = source.replacen(
            r#"width="24" height="24""#,
            &format!(r#"x="{pad}" y="{pad}" width="{glyph}" height="{glyph}""#),
            1,
        );
        let mask = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}">
            <defs><filter id="blur" filterUnits="userSpaceOnUse" x="0" y="0" width="{size}" height="{size}">
            <feGaussianBlur stdDeviation="{blur}"/></filter></defs>
            <g filter="url(#blur)">{shape}</g></svg>"##
        );
        Self { mask, size }
    }

    fn layer(&self, color: Hsla) -> Svg {
        let offset = px((TILE_SIZE - self.size) / 2.);
        svg()
            .data(self.mask.as_bytes())
            .absolute()
            .top(offset)
            .left(offset)
            .size(px(self.size))
            .text_color(color)
    }
}

struct Glyphs {
    glass: Halo,
    neon: String,
    ink: String,
    idle: Halo,
    lit: Halo,
}

static GLYPHS: LazyLock<[Glyphs; TILES.len()]> = LazyLock::new(|| {
    TILES.map(|(name, _, _)| {
        let source = assets::glyph(name);
        let stroke = |width| {
            source.replacen(
                r#"stroke-width="2""#,
                &format!(r#"stroke-width="{width}""#),
                1,
            )
        };
        let neon = stroke(1.75);
        Glyphs {
            glass: Halo::new(source, GLASS_SIZE, 3.),
            idle: Halo::new(&neon, NEON_SIZE, 4.),
            lit: Halo::new(&neon, NEON_SIZE, 6.),
            neon,
            ink: stroke(2.4),
        }
    })
});

fn relay_hover(source: &str, light: bool) -> String {
    let slope = if light { 0.9 } else { 1.15 };
    let filter = format!(
        r##"<filter id="hover" color-interpolation-filters="sRGB"><feComponentTransfer>
        <feFuncR type="linear" slope="{slope}"/><feFuncG type="linear" slope="{slope}"/>
        <feFuncB type="linear" slope="{slope}"/></feComponentTransfer></filter></defs><g filter="url(#hover)">"##
    );
    source
        .replace("</defs>", &filter)
        .replace("</svg>", "</g></svg>")
}

const RELAY_NIGHT: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26">
    <defs><linearGradient id="pane" x2="1" y2="1"><stop stop-color="#292856"/>
    <stop offset=".55" stop-color="#151532"/><stop offset="1" stop-color="#090b1a"/></linearGradient></defs>
    <rect width="26" height="26" rx="6" fill="url(#pane)"/></svg>"##;

impl Desktop {
    pub(super) fn tile(&self, i: usize, active: bool) -> Div {
        let style = string(&self.data["settings"]["general"]["sidebarIcons"]);
        let (name, from, to) = TILES[i];
        let light = self.theme.light;
        let base = row()
            .size(px(TILE_SIZE))
            .relative()
            .justify_center()
            .rounded(px(6.))
            .flex_none();
        let from_color = Hsla::from(rgb(from));
        let to_color = Hsla::from(rgb(to));
        let glow =
            |size: f32, color: Hsla| BoxShadow::new(px(0.), px(0.), color).blur_radius(px(size));
        let edge = |color| {
            BoxShadow::new(px(0.), px(0.), color)
                .spread_radius(px(1.))
                .inset()
        };
        let sheen = |a| BoxShadow::new(px(0.), px(1.), white().opacity(a)).inset();
        match style {
            "tiles" => base
                .bg(linear_gradient(
                    160.,
                    linear_color_stop(from_color, 0.),
                    linear_color_stop(to_color, 1.),
                ))
                .shadow(vec![sheen(0.28), edge(gpui::black().opacity(0.14))])
                .child(icon(name, 16., white())),
            "relay" => {
                let key = format!("{}{}", PAGES[i], if light { "light" } else { "dark" });
                base.when(light, |d| {
                    d.bg(linear_gradient(
                        135.,
                        linear_color_stop(white(), 0.),
                        linear_color_stop(rgb(0xeceeff), 1.),
                    ))
                })
                .when(!light, |d| {
                    d.child(
                        art(RELAY_NIGHT.into(), TILE_SIZE, TILE_SIZE, self.scale)
                            .absolute()
                            .inset_0()
                            .size_full(),
                    )
                })
                .shadow({
                    let ring: Hsla = rgb(if light { 0x2f62f0 } else { 0x8ff8ff }).into();
                    let mut effects = vec![edge(if light {
                        Hsla::from(rgb(0x463cb4)).opacity(0.18)
                    } else {
                        white().opacity(0.18)
                    })];
                    if light {
                        effects.push(
                            BoxShadow::new(px(0.), px(1.), Hsla::from(rgb(0x0f172a)).opacity(0.08))
                                .blur_radius(px(2.)),
                        );
                    }
                    if active {
                        effects.extend([
                            BoxShadow::new(px(0.), px(0.), ring).spread_radius(px(1.5)),
                            glow(12., ring.opacity(0.4)),
                        ]);
                    }
                    effects
                })
                .child(
                    asset_img(&key, 20., 20., self.scale, true)
                        .group_hover(PAGES[i], |d| d.opacity(0.)),
                )
                .child(
                    art(
                        relay_hover(assets::glyph(&key), light),
                        20.,
                        20.,
                        self.scale,
                    )
                    .absolute()
                    .size(px(20.))
                    .opacity(0.)
                    .group_hover(PAGES[i], |d| d.opacity(1.)),
                )
            }
            "neon-ink" => base
                .when(light && !active, |d| {
                    d.group_hover(PAGES[i], |d| d.bg(from_color.opacity(0.24)))
                })
                .when(light, |d| {
                    d.size(px(30.)).rounded_full().bg(if active {
                        to_color
                    } else {
                        from_color.opacity(0.18)
                    })
                })
                .when(!light, |d| {
                    let lit = GLYPHS[i].lit.layer(from_color);
                    if active {
                        d.child(lit)
                    } else {
                        d.child(
                            GLYPHS[i]
                                .idle
                                .layer(from_color.opacity(0.7))
                                .group_hover(PAGES[i], |s| s.opacity(0.)),
                        )
                        .child(lit.opacity(0.).group_hover(PAGES[i], |s| s.opacity(1.)))
                    }
                })
                .child(
                    svg()
                        .data(
                            if light {
                                &GLYPHS[i].ink
                            } else {
                                &GLYPHS[i].neon
                            }
                            .as_bytes(),
                        )
                        .size(px(NEON_SIZE))
                        .text_color(if light {
                            if active { white() } else { to_color }
                        } else {
                            from_color
                                .to_rgb()
                                .blend(white().opacity(0.5).into())
                                .into()
                        }),
                ),
            _ => {
                let (strength, alpha) = if light { (0.35, 0.6) } else { (0.8, 0.05) };
                let rim = if light {
                    vec![sheen(1.), edge(white().opacity(0.9))]
                } else {
                    vec![sheen(0.22), edge(white().opacity(0.14))]
                };
                let effects = |hover: bool| {
                    let mut stack = if light {
                        vec![
                            BoxShadow::new(px(0.), px(1.), Hsla::from(rgb(0x0f172a)).opacity(0.14))
                                .blur_radius(px(3.)),
                        ]
                    } else {
                        Vec::new()
                    };
                    if active {
                        stack.push(glow(14., from_color.opacity(0.53)))
                    } else if hover {
                        stack.push(glow(8., from_color.opacity(0.33)))
                    }
                    stack
                };
                // CSS circle radius reaches the farthest corner from (30%, 28%).
                let radius = 0.7_f32.hypot(0.72);
                let glass = art(
                    format!(
                        r##"<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 26 26"><defs>
                <radialGradient id="g" cx=".3" cy=".28" r="{radius}"><stop stop-color="#{from:06x}" stop-opacity="{strength}"/><stop offset=".62" stop-color="#{to:06x}" stop-opacity=".2"/><stop offset=".8" stop-color="#{to:06x}" stop-opacity="0"/></radialGradient></defs>
                <rect width="26" height="26" rx="6" fill="url(#g)"/></svg>"##
                    ),
                    TILE_SIZE,
                    TILE_SIZE,
                    self.scale,
                );
                base.bg(white().opacity(alpha))
                    .shadow(effects(false))
                    .group_hover(PAGES[i], |d| d.shadow(effects(true)))
                    .child(glass.absolute().inset_0().size_full())
                    .child(div().absolute().inset_0().rounded(px(6.)).shadow(rim))
                    .when(!light, |d| d.child(GLYPHS[i].glass.layer(from_color)))
                    .child(icon(
                        name,
                        GLASS_SIZE,
                        if light { to_color } else { white() },
                    ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[gpui::test]
    fn all_glyphs_render_with_scheme_specific_strokes_and_brightness(
        cx: &mut gpui::TestAppContext,
    ) {
        let renderer = cx.read(gpui::App::svg_renderer);
        let measure = |source: &str, channel: fn([u64; 4]) -> u64| {
            let image = renderer.render_single_frame(source.as_bytes(), 1.).unwrap();
            let (pixels, _) = image.as_bytes(0).unwrap().as_chunks::<4>();
            pixels
                .iter()
                .map(|p| channel(p.map(u64::from)))
                .sum::<u64>()
        };
        let coverage = |source: &str| measure(source, |pixel| pixel[3]);
        let brightness = |source: &str| measure(source, |[b, g, r, a]| (b + g + r) * a);
        for (i, glyph) in GLYPHS.iter().enumerate() {
            assert!(coverage(&glyph.ink) > coverage(&glyph.neon));
            for halo in [&glyph.glass, &glyph.idle, &glyph.lit] {
                assert!(coverage(&halo.mask) > 0);
            }
            for (scheme, light) in [("light", true), ("dark", false)] {
                let source = assets::glyph(&format!("{}{scheme}", PAGES[i]));
                let hover = brightness(&relay_hover(source, light));
                let normal = brightness(source);
                assert!(if light {
                    hover < normal
                } else {
                    hover > normal
                });
            }
        }
    }
}
