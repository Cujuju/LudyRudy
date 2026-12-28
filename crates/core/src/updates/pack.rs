mod delta;
#[cfg(test)]
mod tests;
use super::*;
use serde_json::json;
use sha2::Sha256;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const INVALID: &str = "Malformed or incompatible update index.";
const ACCESS_BITS: u32 = 0o777;
#[cfg(unix)]
const PERMISSION_BITS: u32 = 0o7777;
#[cfg(target_os = "linux")]
const APPIMAGE_MODE: u32 = 0o755;
const MAX_CHUNK: usize = 256 * 1024;
const MAX_INDEX: usize = 32 * 1024 * 1024;
const MAX_PACK: u64 = 1024 * 1024 * 1024;
#[derive(Deserialize)]
pub(super) struct Index {
    format: u8,
    chunking: serde_json::Value,
    pub pack: String,
    chunks: Vec<Chunk>,
    entries: Vec<Entry>,
}
#[derive(Deserialize)]
struct Chunk {
    #[serde(skip)]
    local: Option<u64>,
    hash: String,
    offset: u64,
    size: usize,
    length: usize,
    compressed: bool,
}
#[derive(Deserialize)]
struct Entry {
    path: String,
    mode: u32,
    #[serde(flatten)]
    body: Body,
}

#[cfg(unix)]
impl Entry {
    fn installed_mode(&self) -> u32 {
        // Linux publishes a single AppImage. Its download may have lost the execute bits.
        #[cfg(target_os = "linux")]
        {
            APPIMAGE_MODE
        }
        #[cfg(target_os = "macos")]
        {
            self.mode
        }
    }
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Body {
    Dir,
    File {
        size: u64,
        sha512: String,
        chunks: Vec<usize>,
    },
}

fn decode(bytes: &[u8], limit: usize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    brotli_decompressor::Decompressor::new(bytes, 8192)
        .take(limit as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|_| INVALID)?;
    if out.len() > limit {
        return Err(INVALID.into());
    }
    Ok(out)
}

impl Index {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let index: Self =
            serde_json::from_slice(&decode(bytes, MAX_INDEX)?).map_err(|_| INVALID)?;
        index.validate()?;
        Ok(index)
    }
    /// The publisher may pack changed chunks first, so index order can differ from pack order.
    fn packed(&self) -> Vec<&Chunk> {
        let mut chunks: Vec<_> = self.chunks.iter().collect();
        chunks.sort_by_key(|c| c.offset);
        chunks
    }
    pub fn size(&self) -> u64 {
        self.packed().last().map_or(0, |c| c.offset + c.size as u64)
    }
    fn validate(&self) -> Result<()> {
        let chunking = json!({"algorithm":"gear-cdc-v1","min":delta::MIN_CHUNK,"avg":delta::AVG_CHUNK,"max":MAX_CHUNK});
        if self.format != 1
            || self.chunking != chunking
            || !safe_name(&self.pack)
            || self.chunks.is_empty()
        {
            return Err(INVALID.into());
        }
        let mut end = 0;
        for chunk in self.packed() {
            if chunk.offset != end
                || !(1..=MAX_CHUNK).contains(&chunk.length)
                || !(1..=chunk.length).contains(&chunk.size)
                || (!chunk.compressed && chunk.size != chunk.length)
            {
                return Err(INVALID.into());
            }
            end += chunk.size as u64;
            if end > MAX_PACK {
                return Err(INVALID.into());
            }
        }
        let root = self.entries.first().ok_or(INVALID)?;
        let mac = cfg!(target_os = "macos");
        if mac {
            if root.path != "LudyRudy.app" || !matches!(root.body, Body::Dir) {
                return Err(INVALID.into());
            }
        } else if self.entries.len() != 1
            || root.path != self.pack
            || !matches!(root.body, Body::File { .. })
            || !root
                .path
                .ends_with(if cfg!(windows) { ".exe" } else { ".AppImage" })
        {
            return Err(INVALID.into());
        }
        let mut dirs = HashSet::new();
        let mut seen = HashSet::new();
        let mut total = 0u64;
        for e in &self.entries {
            if e.mode > ACCESS_BITS
                || !seen.insert(&e.path)
                || e.path.contains(['\\', ':', '\0'])
                || e.path
                    .split('/')
                    .any(|part| matches!(part, "" | "." | ".."))
                || (e.path != root.path
                    && !e
                        .path
                        .rsplit_once('/')
                        .is_some_and(|(parent, _)| dirs.contains(parent)))
            {
                return Err(INVALID.into());
            }
            match &e.body {
                Body::Dir => {
                    dirs.insert(e.path.as_str());
                }
                Body::File { chunks, size, .. } => {
                    let mut length = 0u64;
                    for &i in chunks {
                        length += self.chunks.get(i).ok_or(INVALID)?.length as u64;
                    }
                    total += length;
                    if *size != length || total > MAX_PACK {
                        return Err(INVALID.into());
                    }
                }
            }
        }
        Ok(())
    }

    pub fn rebuild(&self, dir: &Path, mut pack: File) -> Result<PathBuf> {
        let mut stored = vec![0; MAX_CHUNK];
        for entry in &self.entries {
            let path = dir.join(&entry.path);
            match &entry.body {
                Body::Dir => fs::create_dir(&path).map_err(io_error)?,
                Body::File { sha512, chunks, .. } => {
                    let mut out = File::create_new(&path).map_err(io_error)?;
                    let mut digest = Sha512::new();
                    for &i in chunks {
                        let c = &self.chunks[i];
                        pack.seek(SeekFrom::Start(c.local.unwrap_or(c.offset)))
                            .map_err(io_error)?;
                        let size = if c.local.is_some() { c.length } else { c.size };
                        let bytes = &mut stored[..size];
                        pack.read_exact(bytes).map_err(io_error)?;
                        let decoded;
                        let bytes = if c.compressed && c.local.is_none() {
                            decoded = decode(bytes, c.length)?;
                            decoded.as_slice()
                        } else {
                            bytes
                        };
                        if bytes.len() != c.length
                            || STANDARD.encode(Sha256::digest(bytes)) != c.hash
                        {
                            return Err("Update chunk verification failed.".into());
                        }
                        out.write_all(bytes).map_err(io_error)?;
                        digest.update(bytes);
                    }
                    if STANDARD.encode(digest.finalize()) != *sha512 {
                        return Err("Update file verification failed.".into());
                    }
                    out.sync_all().map_err(io_error)?;
                }
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(entry.installed_mode()))
                    .map_err(io_error)?;
            }
        }
        Ok(dir.join(&self.entries[0].path))
    }
    pub fn verify(&self, dir: &Path) -> Result<()> {
        let mut expected = HashSet::new();
        for entry in &self.entries {
            let path = dir.join(&entry.path);
            let meta = fs::symlink_metadata(&path).map_err(io_error)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & PERMISSION_BITS != entry.installed_mode() {
                    return Err("The staged update permissions changed.".into());
                }
            }
            match &entry.body {
                Body::Dir if meta.is_dir() => {}
                Body::File { sha512, size, .. } if meta.is_file() && meta.len() == *size => {
                    let mut file = File::open(&path).map_err(io_error)?;
                    let mut digest = Sha512::new();
                    std::io::copy(&mut file, &mut digest).map_err(io_error)?;
                    if STANDARD.encode(digest.finalize()) != *sha512 {
                        return Err("The staged update changed.".into());
                    }
                }
                _ => return Err(INVALID.into()),
            }
            expected.insert(path);
        }
        for entry in self.entries.iter().filter(|e| matches!(e.body, Body::Dir)) {
            for item in fs::read_dir(dir.join(&entry.path)).map_err(io_error)? {
                if !expected.contains(&item.map_err(io_error)?.path()) {
                    return Err(INVALID.into());
                }
            }
        }
        Ok(())
    }
}
