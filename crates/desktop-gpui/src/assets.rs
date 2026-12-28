use gpui::{AssetSource, DevicePixels, RenderImage, Result, SharedString, SvgRenderer, SvgSize};
use std::{
    borrow::Cow,
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    sync::{Arc, LazyLock, Mutex},
};
pub struct Assets;
static ICONS: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("icons.json")).expect("embedded Lucide and Relay icons")
});
// Bound exact-size rasters for dynamically generated artwork and route backdrops.
const MAX_RASTER_CACHE: usize = 512;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct RasterKey {
    hash_a: u64,
    hash_b: u64,
    len: usize,
    width: u32,
    height: u32,
}

static RASTER_CACHE: LazyLock<Mutex<HashMap<RasterKey, Arc<RenderImage>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn glyph(name: &str) -> &'static str {
    &ICONS[name]
}

fn content_hashes(bytes: &[u8]) -> (u64, u64) {
    let mut a = DefaultHasher::new();
    bytes.hash(&mut a);
    let mut b = DefaultHasher::new();
    0x9e37_79b9_7f4a_7c15_u64.hash(&mut b);
    bytes.hash(&mut b);
    (a.finish(), b.finish())
}

fn physical_px(logical: f32, scale: f32) -> u32 {
    (logical * scale).round().max(1.) as u32
}

fn parse_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    for quote in ['"', '\''] {
        let needle = format!("{name}={quote}");
        if let Some(rest) = tag.split_once(&needle).map(|(_, r)| r)
            && let Some((value, _)) = rest.split_once(quote)
        {
            return Some(value);
        }
    }
    None
}

fn svg_aspect(bytes: &[u8]) -> Option<(f32, f32)> {
    let text = std::str::from_utf8(bytes).ok()?;
    let start = text.find("<svg")?;
    let end = text[start..].find('>')?;
    let tag = &text[start..start + end];
    if let Some(vb) = parse_attr(tag, "viewBox") {
        let mut nums = vb
            .split(|c: char| c.is_ascii_whitespace() || c == ',')
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<f32>().ok());
        let (_, _, w, h) = (nums.next()?, nums.next()?, nums.next()?, nums.next()?);
        if w > 0. && h > 0. {
            return Some((w, h));
        }
    }
    let parse_dim = |s: &str| s.trim().trim_end_matches("px").parse::<f32>().ok();
    let w = parse_dim(parse_attr(tag, "width")?)?;
    let h = parse_dim(parse_attr(tag, "height")?)?;
    (w > 0. && h > 0.).then_some((w, h))
}

pub(crate) fn rasterize_bytes(
    renderer: &SvgRenderer,
    bytes: &[u8],
    width: f32,
    height: f32,
    scale: f32,
    contain: bool,
) -> Option<Arc<RenderImage>> {
    let pw = physical_px(width, scale);
    let ph = physical_px(height, scale);
    let (rw, rh) = if contain && let Some((vw, vh)) = svg_aspect(bytes) {
        let s = (pw as f32 / vw).min(ph as f32 / vh);
        (
            (vw * s).round().max(1.) as u32,
            (vh * s).round().max(1.) as u32,
        )
    } else {
        (pw, ph)
    };
    let (hash_a, hash_b) = content_hashes(bytes);
    let key = RasterKey {
        hash_a,
        hash_b,
        len: bytes.len(),
        width: rw,
        height: rh,
    };
    if let Some(hit) = RASTER_CACHE.lock().unwrap().get(&key).cloned() {
        return Some(hit);
    }
    let parsed = renderer.parse_svg(bytes).ok()?;
    let image = renderer
        .render_parsed(
            &parsed,
            SvgSize::ExactSize(gpui::size(DevicePixels(rw as i32), DevicePixels(rh as i32))),
        )
        .ok()?;
    let mut cache = RASTER_CACHE.lock().unwrap();
    if cache.len() >= MAX_RASTER_CACHE {
        cache.clear();
    }
    cache.insert(key, image.clone());
    Some(image)
}

pub(crate) fn rasterize_asset(
    renderer: &SvgRenderer,
    path: &str,
    width: f32,
    height: f32,
    scale: f32,
    contain: bool,
) -> Option<Arc<RenderImage>> {
    let bytes = Assets.load(path).ok()??;
    rasterize_bytes(renderer, &bytes, width, height, scale, contain)
}
impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        let bytes: &'static [u8] = match path {
            "relay.svg" => include_bytes!("../../../src/renderer/public/relay.svg"),
            "wordmark.svg" => include_bytes!("../../../src/renderer/public/wordmark.svg"),
            "azure.svg" => include_bytes!("../../../src/renderer/src/assets/providers/azure.svg"),
            "b2.svg" => include_bytes!("../../../src/renderer/src/assets/providers/b2.svg"),
            "box.svg" => include_bytes!("../../../src/renderer/src/assets/providers/box.svg"),
            "cloudinary.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/cloudinary.svg")
            }
            "drive.svg" => include_bytes!("../../../src/renderer/src/assets/providers/drive.svg"),
            "dropbox.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/dropbox.svg")
            }
            "filen.svg" => include_bytes!("../../../src/renderer/src/assets/providers/filen.svg"),
            "filescom.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/filescom.svg")
            }
            "google-cloud-storage.svg" => include_bytes!(
                "../../../src/renderer/src/assets/providers/google-cloud-storage.svg"
            ),
            "google-photos.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/google-photos.svg")
            }
            "hdfs.svg" => include_bytes!("../../../src/renderer/src/assets/providers/hdfs.svg"),
            "huaweidrive.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/huaweidrive.svg")
            }
            "iclouddrive.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/iclouddrive.svg")
            }
            "internetarchive.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/internetarchive.svg")
            }
            "kdrive.svg" => include_bytes!("../../../src/renderer/src/assets/providers/kdrive.svg"),
            "mailru.svg" => include_bytes!("../../../src/renderer/src/assets/providers/mailru.svg"),
            "mega.svg" => include_bytes!("../../../src/renderer/src/assets/providers/mega.svg"),
            "netstorage.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/netstorage.svg")
            }
            "onedrive.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/onedrive.svg")
            }
            "oracleobjectstorage.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/oracleobjectstorage.svg")
            }
            "pcloud.svg" => include_bytes!("../../../src/renderer/src/assets/providers/pcloud.svg"),
            "premiumizeme.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/premiumizeme.svg")
            }
            "protondrive.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/protondrive.svg")
            }
            "s3.svg" => include_bytes!("../../../src/renderer/src/assets/providers/s3.svg"),
            "seafile.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/seafile.svg")
            }
            "sharefile.svg" => {
                include_bytes!("../../../src/renderer/src/assets/providers/sharefile.svg")
            }
            "storj.svg" => include_bytes!("../../../src/renderer/src/assets/providers/storj.svg"),
            "swift.svg" => include_bytes!("../../../src/renderer/src/assets/providers/swift.svg"),
            "yandex.svg" => include_bytes!("../../../src/renderer/src/assets/providers/yandex.svg"),
            "zoho.svg" => include_bytes!("../../../src/renderer/src/assets/providers/zoho.svg"),
            _ => match ICONS.get(path) {
                Some(data) => data.as_bytes(),
                None => return Ok(None),
            },
        };
        let tint = match path {
            "drive.svg" => {
                // The SVG renderer resolves mask references through the SVG 1.1 namespace.
                let svg = std::str::from_utf8(bytes)?
                    .replacen(
                        "<svg ",
                        r#"<svg xmlns:xlink="http://www.w3.org/1999/xlink" "#,
                        1,
                    )
                    .replace("<use href=", "<use xlink:href=");
                return Ok(Some(Cow::Owned(svg.into_bytes())));
            }
            "b2.svg" => "#E21E29",
            "mega.svg" => "#D9272E",
            "yandex.svg" => "#5282FF",
            "huaweidrive.svg" => "#FF0000",
            "kdrive.svg" => "#0098FF",
            "mailru.svg" => "#005FF9",
            _ => return Ok(Some(Cow::Borrowed(bytes))),
        };
        Ok(Some(Cow::Owned(
            std::str::from_utf8(bytes)?
                .replace("currentColor", tint)
                .into_bytes(),
        )))
    }
    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        Ok(ICONS
            .keys()
            .filter(|k| k.starts_with(path))
            .cloned()
            .map(Into::into)
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[gpui::test]
    fn rasterize_asset_uses_exact_physical_pixels_and_preserves_aspect(
        cx: &mut gpui::TestAppContext,
    ) {
        let renderer = cx.read(gpui::App::svg_renderer);
        let s3_1x = rasterize_asset(&renderer, "s3.svg", 16., 16., 1., true).unwrap();
        assert_eq!(
            s3_1x.size(0),
            gpui::size(DevicePixels(16), DevicePixels(16))
        );

        let s3_15x = rasterize_asset(&renderer, "s3.svg", 16., 16., 1.5, true).unwrap();
        assert_eq!(
            s3_15x.size(0),
            gpui::size(DevicePixels(24), DevicePixels(24))
        );

        let b2_2x = rasterize_asset(&renderer, "b2.svg", 20., 20., 2., true).unwrap();
        assert_eq!(
            b2_2x.size(0),
            gpui::size(DevicePixels(40), DevicePixels(40))
        );

        // drive.svg has viewBox 0 0 256 238; contain preserves its aspect ratio.
        let drive_1x = rasterize_asset(&renderer, "drive.svg", 20., 20., 1., true).unwrap();
        assert_eq!(
            drive_1x.size(0),
            gpui::size(DevicePixels(20), DevicePixels(19))
        );

        // filescom.svg is taller than wide (301.04 x 311.71).
        let filescom_1x = rasterize_asset(&renderer, "filescom.svg", 20., 20., 1., true).unwrap();
        assert_eq!(
            filescom_1x.size(0),
            gpui::size(DevicePixels(19), DevicePixels(20))
        );

        // Repeated calls reuse the cached RenderImage (same GPU ImageId).
        let s3_cached = rasterize_asset(&renderer, "s3.svg", 16., 16., 1., true).unwrap();
        assert!(Arc::ptr_eq(&s3_1x, &s3_cached));
    }
}
