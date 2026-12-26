use super::*;
use std::fmt::Write;

const MIDPOINT: f32 = 0.35;
const ACCENT_SUBTLE: f32 = 0.14;

fn opacity(radius: f32) -> f32 {
    // CSS interpolation hints put half the color transition at the specified radius.
    ACCENT_SUBTLE * (1. - radius.powf(0.5_f32.log(MIDPOINT)))
}

fn texture(t: Theme) -> Arc<gpui::Image> {
    let accent = hex(t.accent);
    // Quadratic spacing samples the steeper part near the center more densely.
    const INTERVALS: usize = 16;
    let mut stops = String::new();
    for i in 0..=INTERVALS {
        let radius = (i as f32 / INTERVALS as f32).powi(2);
        write!(
            stops,
            r#"<stop offset="{radius}" stop-color="{accent}" stop-opacity="{}"/>"#,
            opacity(radius)
        )
        .unwrap();
    }
    let svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240">
      <defs><radialGradient id="bay" cx="0" cy="0" r="1" gradientTransform="translate(0 .5) scale(1 .5)">{stops}</radialGradient></defs>
      <rect width="100%" height="100%" fill="url(#bay)"/></svg>"##
    );
    Arc::new(gpui::Image::from_bytes(
        gpui::ImageFormat::Svg,
        svg.into_bytes(),
    ))
}

pub(super) fn background(t: Theme, window: &mut Window, cx: &mut App) -> Img {
    let image = window.use_keyed_state(format!("drive-glow-{}", t.id), cx, |_, _| texture(t));
    img(image.read(cx).clone())
        .absolute()
        .inset_0()
        .size_full()
        .object_fit(gpui::ObjectFit::Fill)
}
