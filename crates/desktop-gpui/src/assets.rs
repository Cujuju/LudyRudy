use gpui::{AssetSource, Result, SharedString};
use std::{borrow::Cow, collections::HashMap, sync::LazyLock};
pub struct Assets;
static ICONS: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("icons.json")).expect("embedded Lucide and Relay icons")
});
pub(crate) fn glyph(name: &str) -> &'static str {
    &ICONS[name]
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
