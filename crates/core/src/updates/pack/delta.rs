//! Match the publisher's gear-cdc-v1 boundaries and download only missing runs.
use super::*;
use reqwest::header::{CONTENT_RANGE, RANGE};
use std::collections::HashMap;
use std::ops::Range;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

pub(super) const MIN_CHUNK: usize = 16 * 1024;
pub(super) const AVG_CHUNK: usize = 64 * 1024;
const RANGE_GAP: u64 = MAX_CHUNK as u64;
const STRICT_MASK: u32 = (AVG_CHUNK * 2 - 1) as u32;
const LOOSE_MASK: u32 = (AVG_CHUNK / 2 - 1) as u32;

fn scan(path: &Path, mut found: impl FnMut(&[u8]) -> Result<()>) -> Result<()> {
    let Ok(mut file) = File::open(path) else {
        return Ok(());
    };
    let table: [u32; 256] = std::array::from_fn(|i| {
        let bytes = Sha256::digest(format!("gear-cdc-v1:{i}"));
        u32::from_be_bytes(bytes[..4].try_into().unwrap())
    });
    let mut gear = 0u32;
    let mut chunk = Vec::with_capacity(MAX_CHUNK);
    let mut input = vec![0; MAX_CHUNK];
    // A missing or unreadable seed leaves those ranges in the download.
    while let Ok(n) = file.read(&mut input) {
        if n == 0 {
            if !chunk.is_empty() {
                found(&chunk)?;
            }
            break;
        }
        for &byte in &input[..n] {
            chunk.push(byte);
            if chunk.len() < MIN_CHUNK {
                continue;
            }
            gear = (gear << 1).wrapping_add(table[byte as usize]);
            let mask = if chunk.len() < AVG_CHUNK {
                STRICT_MASK
            } else {
                LOOSE_MASK
            };
            if gear & mask == 0 || chunk.len() == MAX_CHUNK {
                found(&chunk)?;
                gear = 0;
                chunk.clear();
            }
        }
    }
    Ok(())
}

impl Index {
    pub fn seed(&mut self, source: &Path, pack: &mut File) -> Result<Vec<Range<u64>>> {
        let mut wanted = HashMap::<String, Vec<usize>>::new();
        for (i, c) in self.chunks.iter().enumerate() {
            wanted.entry(c.hash.clone()).or_default().push(i);
        }
        // Keep local chunks uncompressed after the signed pack's address space.
        let mut offset = self.size();
        pack.seek(SeekFrom::Start(offset)).map_err(io_error)?;
        for entry in &self.entries {
            if !matches!(entry.body, Body::File { .. }) {
                continue;
            }
            let path = match entry.path.split_once('/') {
                None => source.to_owned(),
                Some((_, relative)) => source.join(relative),
            };
            if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_PACK) {
                continue;
            }
            scan(&path, |chunk| {
                if let Some(indices) = wanted.remove(&STANDARD.encode(Sha256::digest(chunk))) {
                    pack.write_all(chunk).map_err(io_error)?;
                    for i in indices {
                        self.chunks[i].local = Some(offset);
                    }
                    offset += chunk.len() as u64;
                }
                Ok(())
            })?;
        }
        let mut ranges: Vec<Range<u64>> = vec![];
        for c in self.packed().into_iter().filter(|c| c.local.is_none()) {
            let end = c.offset + c.size as u64;
            if let Some(last) = ranges.last_mut()
                && c.offset - last.end <= RANGE_GAP
            {
                last.end = end;
            } else {
                ranges.push(c.offset..end);
            }
        }
        Ok(ranges)
    }

    pub async fn fill(
        &self,
        client: &Client,
        url: &str,
        pack: File,
        ranges: Vec<Range<u64>>,
        progress: impl Fn(u8),
    ) -> Result<File> {
        let total: u64 = ranges.iter().map(|r| r.end - r.start).sum();
        let mut out = tokio::fs::File::from_std(pack);
        let mut received = 0;
        for r in ranges {
            let span = format!("{}-{}", r.start, r.end - 1);
            let mut res = client
                .get(url)
                .header(RANGE, format!("bytes={span}"))
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
                .map_err(|e| e.without_url().to_string())?;
            let expected = format!("bytes {span}/{}", self.size());
            match res.status().as_u16() {
                200 if r.start == 0 && r.end == self.size() => (),
                206 if res
                    .headers()
                    .get(CONTENT_RANGE)
                    .is_some_and(|v| v == expected.as_str()) => {}
                _ => {
                    return Err(format!(
                        "Unexpected update range response ({}).",
                        res.status()
                    ));
                }
            }
            out.seek(SeekFrom::Start(r.start)).await.map_err(io_error)?;
            let mut pos = r.start;
            while let Some(bytes) = res.chunk().await.map_err(|e| e.without_url().to_string())? {
                pos += bytes.len() as u64;
                if pos > r.end {
                    return Err("Update exceeds its signed size.".into());
                }
                out.write_all(&bytes).await.map_err(io_error)?;
                received += bytes.len() as u64;
                progress((received * 100 / total) as u8);
            }
            if pos != r.end {
                return Err("Incomplete update download.".into());
            }
        }
        out.flush().await.map_err(io_error)?;
        progress(100);
        Ok(out.into_std().await)
    }
}
