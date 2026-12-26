use super::*;
use std::cmp::Ordering;
use std::rc::Rc;

pub(super) const COLUMNS: [(&str, &str); 8] = [
    ("name", "Name"),
    ("type", "Type"),
    ("size", "Size"),
    ("modTime", "Modified"),
    ("mimeType", "MIME type"),
    ("id", "ID"),
    ("tier", "Storage tier"),
    ("encrypted", "Encrypted name"),
];
const DEFAULT_COLUMNS: [bool; 8] = [true, true, true, true, false, false, false, false];

#[derive(Debug)]
pub(super) struct Entry {
    pub data: Value,
    pub kind: &'static str,
    pub folder: bool,
    name: String,
    timestamp: i64,
}
impl Entry {
    pub fn new(data: Value) -> Self {
        let folder = data["isDir"] == true;
        let name = string(&data["name"]).to_lowercase();
        let mime = string(&data["mimeType"])
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        let kind = if folder {
            "Folder"
        } else {
            classify(&name, &mime)
        };
        let timestamp = chrono::DateTime::parse_from_rfc3339(string(&data["modTime"]))
            .map(|t| t.timestamp_millis())
            .unwrap_or(0);
        Self {
            data,
            kind,
            folder,
            name,
            timestamp,
        }
    }
    pub fn cell(&self, key: &str) -> String {
        match key {
            "type" => self.kind.into(),
            "size" if !self.folder => size(&self.data[key]),
            "modTime" => time(&self.data[key], false),
            _ => self.data[key]
                .as_str()
                .filter(|v| !v.is_empty())
                .unwrap_or("—")
                .to_owned(),
        }
    }
    pub fn preview(&self, t: Theme, layout: Preview, scale: f32) -> AnyElement {
        if self.folder {
            let width: f32 = match layout {
                Preview::Inspector => 118.,
                Preview::Grid => 68.,
                Preview::Shelf => 52.,
            };
            let height = (width * 46. / 56.).round();
            let glyph = match self.name.as_str() {
                "audio" | "music" => "audio-lines",
                "exports" => "arrow-up-right",
                "footage" | "videos" => "clapperboard",
                "photos" | "pictures" | "stills" => "image",
                "documents" => "file-text",
                _ => "folder",
            };
            let folder = art(
                format!(
                    r##"<svg xmlns="http://www.w3.org/2000/svg" width="118" height="97" viewBox="0 0 56 46">
                <defs><linearGradient id="folder" x2="0" y2="1"><stop stop-color="{}"/><stop offset="1" stop-color="{}"/></linearGradient></defs>
                <path fill="{}" d="M3 38V9Q3 3 9 3H20L26 9H47Q53 9 53 15V38Z"/>
                <rect x="8" y="12" width="40" height="23" rx="3" fill="{}"/>
                <path fill="url(#folder)" d="M1 21Q1 16 6 16H50Q55 16 55 21L53 37Q52 42 47 42H9Q4 42 3 37Z"/>
                </svg>"##,
                    hex(t.accent_text()),
                    hex(t.accent),
                    hex(t.accent),
                    hex(t.text)
                ),
                width,
                height,
                scale,
            );
            return div()
                .relative()
                .flex_none()
                .w(px(width))
                .h(px(height))
                .child(folder.size_full())
                .child(
                    div()
                        .absolute()
                        .top(relative(21. / 46.))
                        .left(relative(20. / 56.))
                        .child(icon(glyph, (width * 16. / 56.).round(), t.on_accent)),
                )
                .into_any_element();
        }
        if matches!(layout, Preview::Inspector) && self.kind == "PDF" {
            return art(format!(r##"<svg xmlns="http://www.w3.org/2000/svg" width="94" height="116" viewBox="0 0 94 116">
                <path d="M18 5h42l25 25v71q0 8-8 8H18q-8 0-8-8V13q0-8 8-8" fill="{}"/>
                <path d="M60 5v18q0 7 7 7h18Z" fill="{}"/>
                <path d="M24 36h24M24 46h45M24 56h37" stroke="{}" stroke-width="4" stroke-linecap="round"/>
                <rect x="2" y="69" width="58" height="26" rx="5" fill="{}"/>
                <path stroke="{}" fill="none" stroke-width="2.5" d="M16 88V76h7v6h-7M28 76h4q7 6 0 12h-4ZM41 88V76h8m-8 6h7"/></svg>"##,
                hex(t.text),hex(t.secondary),hex(t.muted),hex(t.red_light),hex(t.background)), 94., 116., scale).w(px(94.)).h(px(116.)).into_any_element();
        }
        self.art(
            t,
            if matches!(layout, Preview::Inspector) {
                70.
            } else {
                68.
            },
        )
        .into_any_element()
    }
    pub fn art(&self, t: Theme, side: f32) -> Svg {
        let (glyph, color) = match self.kind {
            "PDF" => ("file-text", t.red_light),
            "Folder" => ("folder", t.accent_light),
            "Video" => ("file-video-camera", t.accent_light),
            "Audio" => ("file-music", t.secondary),
            "Image" => ("file-image", t.accent_light),
            "Code" => ("file-code", t.secondary),
            "Spreadsheet" => ("file-spreadsheet", t.green),
            "Archive" => ("file-archive", t.amber),
            "Presentation" => ("presentation", t.secondary),
            "Text" | "Document" => ("file-text", t.secondary),
            _ => ("file", t.secondary),
        };
        icon(glyph, side, color)
    }
}

pub(super) enum Preview {
    Shelf,
    Grid,
    Inspector,
}

fn classify(name: &str, mime: &str) -> &'static str {
    let contains = |types: &[&str]| types.iter().any(|t| mime.contains(t));
    match mime {
        "application/pdf" => return "PDF",
        _ if mime.starts_with("image/") => return "Image",
        _ if mime.starts_with("video/") => return "Video",
        _ if mime.starts_with("audio/") => return "Audio",
        "text/csv" => return "Spreadsheet",
        _ if contains(&["spreadsheet", "excel"]) => return "Spreadsheet",
        _ if contains(&["presentation", "powerpoint"]) => return "Presentation",
        "application/epub+zip" => return "Document",
        _ if contains(&["wordprocessing", "msword"]) => return "Document",
        "application/json" | "application/xml" | "text/html" | "text/css" => return "Code",
        _ if mime.contains("javascript") => return "Code",
        _ if contains(&["zip", "tar", "gzip", "7z", "rar", "compressed", "archive"]) => {
            return "Archive";
        }
        _ => {}
    }
    match name
        .rsplit_once('.')
        .filter(|(base, _)| !base.is_empty())
        .map(|(_, ext)| ext)
        .unwrap_or_default()
    {
        "pdf" => "PDF",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "tif" | "tiff"
        | "heic" | "avif" | "psd" => "Image",
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "flv" | "wmv" | "m4v" => "Video",
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" => "Audio",
        "xlsx" | "xls" | "csv" | "tsv" | "ods" | "numbers" => "Spreadsheet",
        "pptx" | "ppt" | "odp" | "key" => "Presentation",
        "doc" | "docx" | "odt" | "rtf" | "pages" | "epub" => "Document",
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "zst" | "dmg" | "iso" => {
            "Archive"
        }
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "rs" | "go" | "java" | "c" | "cpp"
        | "h" | "hpp" | "cs" | "rb" | "php" | "sh" | "bash" | "zsh" | "ps1" | "html" | "css"
        | "scss" | "json" | "yaml" | "yml" | "toml" | "xml" | "sql" | "graphql" | "vue"
        | "svelte" | "swift" | "kt" | "dart" => "Code",
        "txt" | "md" | "markdown" | "log" | "ini" | "cfg" | "conf" | "env" => "Text",
        _ if mime.starts_with("text/") => "Text",
        _ => "File",
    }
}

fn natural(mut a: &str, mut b: &str) -> Ordering {
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    while !a.is_empty() && !b.is_empty() {
        let (na, nb) = (digits(a), digits(b));
        if na > 0 && nb > 0 {
            let (x, y) = (
                a[..na].trim_start_matches('0'),
                b[..nb].trim_start_matches('0'),
            );
            let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
            if !order.is_eq() {
                return order;
            }
            a = &a[na..];
            b = &b[nb..];
        } else {
            let (x, y) = (a.chars().next().unwrap(), b.chars().next().unwrap());
            if x != y {
                return x.cmp(&y);
            }
            a = &a[x.len_utf8()..];
            b = &b[y.len_utf8()..];
        }
    }
    a.len().cmp(&b.len())
}

pub(super) type Entries = Rc<Vec<Rc<Entry>>>;
#[derive(Default)]
pub(super) struct Listing {
    pub(super) all: Entries,
    pub files: Entries,
    pub folders: Entries,
    pub visible: Entries,
    pub query: String,
    pub selected: Option<Rc<Entry>>,
    pub sort: usize,
    pub descending: bool,
    pub columns: Option<[bool; 8]>,
    pub page: usize,
    pub grid: bool,
    pub show_folders: bool,
    pub collapsed: bool,
}
impl Listing {
    pub fn columns(&self) -> [bool; 8] {
        self.columns.unwrap_or(DEFAULT_COLUMNS)
    }
    pub fn load(&mut self, data: Value) {
        self.all = Rc::new(match data {
            Value::Array(items) => items.into_iter().map(|v| Rc::new(Entry::new(v))).collect(),
            _ => vec![],
        });
        self.rebuild()
    }
    pub fn rebuild(&mut self) {
        let mut rows: Vec<_> = self
            .all
            .iter()
            .filter(|e| e.name.contains(&self.query))
            .cloned()
            .collect();
        let key = COLUMNS[self.sort].0;
        rows.sort_by(|a, b| {
            if a.folder != b.folder && matches!(key, "name" | "size") {
                return b.folder.cmp(&a.folder);
            }
            let order = match key {
                "name" => natural(&a.name, &b.name),
                "type" => a.kind.cmp(b.kind),
                "size" => a.data[key].as_i64().cmp(&b.data[key].as_i64()),
                "modTime" => a.timestamp.cmp(&b.timestamp),
                _ => string(&a.data[key])
                    .to_lowercase()
                    .cmp(&string(&b.data[key]).to_lowercase()),
            };
            (if self.descending {
                order.reverse()
            } else {
                order
            })
            .then_with(|| natural(&a.name, &b.name))
        });
        self.selected = self.selected.as_ref().and_then(|before| {
            rows.iter()
                .find(|e| {
                    e.folder == before.folder
                        && e.data["id"] == before.data["id"]
                        && (!e.data["id"].is_null() || e.data["path"] == before.data["path"])
                })
                .cloned()
        });
        let (folders, files) = rows.iter().cloned().partition(|v| v.folder);
        self.visible = Rc::new(rows);
        self.files = Rc::new(files);
        self.folders = Rc::new(folders);
        self.page = self
            .page
            .min(self.visible.len().saturating_sub(1) / GRID_PAGE);
        self.show_folders &= self.folders.len() > FOLDER_LIMIT;
    }
    pub fn choose_sort(&mut self, index: usize) {
        self.descending = if index == self.sort {
            !self.descending
        } else {
            matches!(COLUMNS[index].0, "modTime" | "size")
        };
        self.sort = index;
        self.rebuild();
    }
    pub fn rows(&self) -> &Entries {
        if self.show_folders {
            &self.folders
        } else {
            &self.files
        }
    }
    pub fn current(&self) -> Option<&Rc<Entry>> {
        self.selected.as_ref().or_else(|| {
            if self.grid {
                self.visible.get(self.page * GRID_PAGE)
            } else {
                self.rows().first().or_else(|| self.folders.first())
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sort_filters_and_preserves_identity() {
        let mut entries = Listing::default();
        let data = json!([{"name":"A10.png","id":"a","mimeType":"application/pdf"},{"name":"A2","size":10},{"name":"Z","isDir":true}]);
        entries.load(data.clone());
        assert_eq!(entries.current().unwrap().name, "a2");
        entries.selected = Some(entries.files[1].clone());
        entries.choose_sort(2);
        entries.load(data);
        assert_eq!(entries.current().unwrap().kind, "PDF");
        assert!(entries.visible[0].folder);
        entries.query = "z".into();
        entries.rebuild();
        assert_eq!(entries.current().unwrap().kind, "Folder");
    }
    #[test]
    fn extension_and_unicode_order() {
        assert_eq!(classify(".pdf", ""), "File");
        assert_eq!(
            classify("b.xlsx", "application/octet-stream"),
            "Spreadsheet"
        );
        assert_eq!(natural("é21", "é100"), Ordering::Less);
    }
}
