use super::*;
impl Desktop {
    pub(crate) fn logo(&self, kind: &str, side: f32) -> AnyElement {
        let name = match kind {
            "google photos" | "googlephotos" => "google-photos",
            "google cloud storage" | "googlecloudstorage" => "google-cloud-storage",
            "azureblob" | "azurefiles" => "azure",
            "tardigrade" => "storj",
            _ => kind,
        };
        if matches!(
            name,
            "azure"
                | "b2"
                | "box"
                | "cloudinary"
                | "drive"
                | "dropbox"
                | "filen"
                | "filescom"
                | "google-cloud-storage"
                | "google-photos"
                | "hdfs"
                | "huaweidrive"
                | "iclouddrive"
                | "internetarchive"
                | "kdrive"
                | "mailru"
                | "mega"
                | "netstorage"
                | "onedrive"
                | "oracleobjectstorage"
                | "pcloud"
                | "premiumizeme"
                | "protondrive"
                | "s3"
                | "seafile"
                | "sharefile"
                | "storj"
                | "swift"
                | "yandex"
                | "zoho"
        ) {
            // These marks have one near-black or inherited color, which dark themes would hide.
            let single = matches!(name, "internetarchive" | "sharefile")
                || (name == "filen" && !self.theme.light);
            if single {
                return icon(&format!("{name}.svg"), side, self.theme.text).into_any_element();
            }
            return provider(name, side, self.scale).into_any_element();
        }
        let Some(glyph) = glyph(kind) else {
            return self.monogram(kind, side).into_any_element();
        };
        let color = if kind == "crypt" {
            self.theme.accent_light
        } else {
            self.theme.secondary
        };
        icon(glyph, side, color).into_any_element()
    }

    /// Initials on a tinted tile, for providers without a mark.
    fn monogram(&self, kind: &str, side: f32) -> Div {
        // Tile tint over the input color, and the text's share of the tile.
        const TINT: f32 = 0.2;
        const TEXT: f32 = 0.55;
        let t = self.theme;
        let tint = [t.accent, t.green, t.amber, t.red][tint_index(kind)];
        row()
            .flex_none()
            .justify_center()
            .size(px(side))
            .rounded(px(3.))
            .bg(t.input.to_rgb().blend(tint.opacity(TINT).into()))
            .text_color(t.text)
            .text_size(px(side * TEXT))
            .line_height(px(side))
            .font_weight(FontWeight::BOLD)
            .child(initials(provider_name(kind)))
    }
}

/// Lucide glyphs for protocols and wrapper backends, as in the renderer's providerIcons.ts.
fn glyph(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "crypt" => "lock-keyhole",
        "local" => "hard-drive",
        "sftp" => "terminal",
        "ftp" => "arrow-left-right",
        "smb" => "network",
        "webdav" | "http" => "globe",
        "memory" => "cpu",
        "alias" => "link-2",
        "cache" => "database",
        "chunker" => "layers",
        "combine" => "folder-tree",
        "compress" => "file-archive",
        "archive" => "archive",
        "hasher" => "hash",
        "union" => "git-merge",
        _ => return None,
    })
}
fn tint_index(kind: &str) -> usize {
    kind.chars().map(|c| c as usize).sum::<usize>() % 4
}
fn initials(name: &str) -> String {
    let text: String = name
        .split(|c: char| !c.is_alphanumeric())
        .filter_map(|word| word.chars().next())
        .take(2)
        .flat_map(char::to_uppercase)
        .collect();
    if text.is_empty() { "?".into() } else { text }
}

#[test]
fn providers_without_a_mark_get_a_glyph_or_initials() {
    assert_eq!(glyph("webdav"), Some("globe"));
    assert_eq!(glyph("koofr"), None);
    assert_eq!(initials("Koofr"), "K");
    assert_eq!(initials("Akamai NetStorage"), "AN");
    assert_eq!(initials("put.io"), "PI");
    assert_eq!(initials(""), "?");
    for kind in [
        "crypt", "local", "sftp", "ftp", "smb", "webdav", "memory", "alias", "cache", "chunker",
        "combine", "compress", "archive", "hasher", "union",
    ] {
        let path = glyph(kind).unwrap();
        assert!(
            gpui::AssetSource::load(&assets::Assets, path)
                .unwrap()
                .is_some(),
            "{path}"
        );
    }
}
