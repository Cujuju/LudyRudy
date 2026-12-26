use super::{MASK, MAX_MESSAGE};
use regex::Regex;
use std::ops::Range;
use std::sync::LazyLock;

static URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b[a-z][a-z0-9+.-]*://([^/\s@]+)@").unwrap());
static INLINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:^|[\s"'(\[])(:?[\p{L}\p{N}_.+@][\p{L}\p{N}_.+@-]*),"#).unwrap()
});
static SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r#"(?i)\b(?:authorization|proxy-authorization|access_token|refresh_token|id_token|client_secret|password2?|pass|secret(?:_access_key)?|"#,
    r#"session_token|private_key|token|api_?key|signature|x-amz-(?:credential|signature|security-token))\b["']?\s*[:=]\s*"#,
    r#"|\b(?:bearer|basic)\s+"#,
)).unwrap()
});

fn quoted_end(bytes: &[u8], start: usize, inline: bool) -> usize {
    let quote = bytes[start];
    let mut index = start + 1;
    while index < bytes.len() {
        if bytes[index] == quote {
            if !inline || bytes.get(index + 1) != Some(&quote) {
                return index + 1;
            }
            index += 1;
        } else if !inline && bytes[index] == b'\\' {
            index += 1
        }
        index += 1;
    }
    bytes.len()
}

fn inline_ranges(text: &str) -> Vec<Range<usize>> {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut cursor = 0;
    while let Some(found) = INLINE.find_at(text, cursor) {
        let start = found.end();
        let mut i = start;
        let mut param = false;
        let mut in_value = false;
        while i < bytes.len() {
            match bytes[i] {
                b':' => break,
                b',' => in_value = false,
                b'=' if !in_value => {
                    param = true;
                    in_value = true;
                    if matches!(bytes.get(i + 1), Some(b'"' | b'\'')) {
                        i = quoted_end(bytes, i + 1, true);
                        continue;
                    }
                }
                ch if ch.is_ascii_whitespace() && !param => break,
                _ => (),
            }
            i += 1;
        }
        if param {
            ranges.push(start..i)
        }
        cursor = i;
    }
    ranges
}

pub(super) fn sanitize(message: &str, secrets: &[String]) -> String {
    let text = message.trim().replace(['\r', '\n'], " ");
    let bytes = text.as_bytes();
    let mut ranges = inline_ranges(&text);
    let mut inline = 0;
    for found in SENSITIVE.find_iter(&text) {
        while inline < ranges.len() && ranges[inline].end <= found.start() {
            inline += 1
        }
        if ranges
            .get(inline)
            .is_some_and(|r| r.contains(&found.start()))
        {
            continue;
        }
        let from = found.end();
        if from == bytes.len() {
            break;
        }
        let key = found.as_str().to_ascii_lowercase();
        if matches!(bytes[from], b'\'' | b'"') {
            let end = quoted_end(bytes, from, false);
            let closed = usize::from(bytes[end - 1] == bytes[from]);
            ranges.push(from + 1..end - closed);
        } else if key.contains("authorization") {
            ranges.push(from..bytes.len());
            break;
        } else {
            let len = text[from..]
                .find([' ', '\t', '&', '"', '\'', ',', ';', ')', '}', ']'])
                .unwrap_or(bytes.len() - from);
            ranges.push(from..from + len);
        }
    }
    for capture in URL.captures_iter(&text) {
        ranges.push(capture.get(1).unwrap().range());
    }
    for secret in secrets.iter().filter(|s| !s.is_empty()) {
        ranges.extend(text.match_indices(secret).map(|(i, s)| i..i + s.len()));
    }
    ranges.sort_unstable_by_key(|r| r.start);
    let mut out = String::new();
    let mut cursor = 0;
    for range in ranges {
        if range.is_empty() || range.end <= cursor {
            continue;
        }
        if range.start >= cursor {
            out.push_str(&text[cursor..range.start]);
            out.push_str(MASK);
        }
        cursor = range.end;
    }
    out.push_str(&text[cursor..]);
    if let Some((end, _)) = out.char_indices().nth(MAX_MESSAGE - 1)
        && out[end..].chars().nth(1).is_some()
    {
        out.truncate(end);
        out.push('…');
    }
    out
}
