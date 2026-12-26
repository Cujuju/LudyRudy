//! Verify the release listing before trusting any update artifact.
mod install;
mod pack;
#[cfg(test)]
mod publisher;
pub use install::{Staged, available};
fn io_error(e: std::io::Error) -> String {
    e.to_string()
}
use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::Client;
use ring::signature::{ED25519, UnparsedPublicKey};
use serde::Deserialize;
use sha2::{Digest, Sha512};
use std::time::Duration;

const REPO: &str = "Cujuju/LudyRudy";
const CONTEXT: &str = "ludyrudy-update-v1";
const PUBLIC_KEY: &str = include_str!("../../../resources/update-public-key.pem");
const METADATA_LIMIT: usize = 8 * 1024 * 1024;
const METADATA_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);
const PLATFORM: &str = if cfg!(windows) {
    "win32"
} else if cfg!(target_os = "macos") {
    "darwin"
} else {
    "linux"
};
const ARCH: &str = if cfg!(target_arch = "aarch64") {
    "arm64"
} else {
    "x64"
};
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}
#[derive(Deserialize)]
struct Asset {
    name: String,
}
#[derive(Deserialize)]
struct Manifest {
    version: String,
    platform: String,
    files: Vec<Listing>,
}
#[derive(Deserialize, Clone)]
struct Listing {
    arch: String,
    name: String,
    sha512: String,
    size: usize,
    signature: String,
}

#[derive(Clone)]
pub struct Update {
    version: String,
    nightly: bool,
    listing: Listing,
    assets: Vec<String>,
}
impl Update {
    pub fn version(&self) -> &str {
        &self.version
    }
    pub fn label(&self) -> String {
        if self.nightly {
            format!("{} (nightly)", self.version)
        } else {
            self.version.clone()
        }
    }
    fn asset(&self, name: &str) -> Result<String> {
        if !self.assets.iter().any(|a| a == name) || !safe_name(name) {
            return Err("The release is missing a required update file.".into());
        }
        Ok(asset_url(&self.version, name))
    }
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}
fn asset_url(version: &str, name: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/v{version}/{name}")
}

fn version(s: &str) -> Option<Vec<u64>> {
    let mut parts = s
        .split('.')
        .map(|p| {
            if p.bytes().all(|b| b.is_ascii_digit()) {
                p.parse().ok()
            } else {
                None
            }
        })
        .collect::<Option<Vec<_>>>()?;
    while parts.last() == Some(&0) {
        parts.pop();
    }
    Some(parts)
}

fn public_key() -> Result<Vec<u8>> {
    decode_key(PUBLIC_KEY)
}
fn decode_key(pem: &str) -> Result<Vec<u8>> {
    // RFC 8410 SubjectPublicKeyInfo for Ed25519 followed by the raw public key.
    const PREFIX: &[u8] = &[
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0,
    ];
    let encoded = pem
        .lines()
        .filter(|l| !l.starts_with('-'))
        .collect::<String>();
    let der = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
    der.strip_prefix(PREFIX)
        .filter(|s| s.len() == 32)
        .map(|s| s.to_vec())
        .ok_or_else(|| "Invalid built-in update key.".into())
}

fn verify(key: &[u8], v: &str, f: &Listing) -> Result<()> {
    let message = format!(
        "{CONTEXT}\n{v}\n{PLATFORM}\n{}\n{}\n{}\n{}",
        f.arch, f.name, f.sha512, f.size
    );
    let signature = STANDARD.decode(&f.signature).unwrap_or_default();
    UnparsedPublicKey::new(&ED25519, key)
        .verify(message.as_bytes(), &signature)
        .map_err(|_| "The update signature is not valid for LudyRudy.".to_owned())
}

fn client() -> Result<Client> {
    Client::builder()
        .user_agent("LudyRudy")
        .https_only(true)
        .connect_timeout(METADATA_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())
}
async fn fetch(client: &Client, url: &str, limit: usize) -> Result<Option<Vec<u8>>> {
    let mut response = client
        .get(url)
        .timeout(METADATA_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!("Update request failed ({}).", response.status()));
    }
    let mut bytes = vec![];
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        if bytes.len() + chunk.len() > limit {
            return Err("Update metadata exceeds its size limit.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(bytes))
}
fn candidates(
    releases: Vec<Release>,
    current: &str,
    nightly: bool,
    manifest: &str,
) -> Result<Vec<Release>> {
    let current = version(current).ok_or("Invalid running version.")?;
    let mut releases: Vec<_> = releases
        .into_iter()
        .filter_map(|r| {
            let v = version(r.tag_name.strip_prefix('v')?)?;
            (v > current
                && !r.draft
                && (nightly || !r.prerelease)
                && r.assets.iter().any(|a| a.name == manifest))
            .then_some((v, r))
        })
        .collect();
    releases.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(releases.into_iter().map(|(_, r)| r).collect())
}
pub async fn check(current: &str, nightly: bool) -> Result<Option<Update>> {
    let client = client()?;
    let suffix = if nightly { "?per_page=30" } else { "/latest" };
    let url = format!("https://api.github.com/repos/{REPO}/releases{suffix}");
    let manifest = format!("update-{PLATFORM}.json");
    let Some(bytes) = fetch(&client, &url, METADATA_LIMIT).await? else {
        return Ok(None);
    };
    let releases = if nightly {
        serde_json::from_slice::<Vec<Release>>(&bytes)
    } else {
        serde_json::from_slice(&bytes).map(|r| vec![r])
    }
    .map_err(|_| "Invalid GitHub release metadata.")?;
    for release in candidates(releases, current, nightly, &manifest)? {
        let v = &release.tag_name[1..];
        let bytes = fetch(&client, &asset_url(v, &manifest), METADATA_LIMIT)
            .await?
            .ok_or("Missing update manifest.")?;
        let data: Manifest =
            serde_json::from_slice(&bytes).map_err(|_| "Invalid update manifest.")?;
        if data.platform != PLATFORM || data.version != v {
            return Err("Update platform or version mismatch.".into());
        }
        let Some(listing) = data.files.into_iter().find(|f| f.arch == ARCH) else {
            continue;
        };
        if listing.name != format!("update-{PLATFORM}-{ARCH}.index")
            || listing.size == 0
            || listing.size > METADATA_LIMIT
        {
            return Err("Invalid update index listing.".into());
        }
        verify(&public_key()?, v, &listing)?;
        let update = Update {
            version: v.into(),
            nightly: release.prerelease,
            listing,
            assets: release.assets.into_iter().map(|a| a.name).collect(),
        };
        update.asset(&update.listing.name)?;
        return Ok(Some(update));
    }
    Ok(None)
}

impl Update {
    async fn index(&self, client: &Client) -> Result<Vec<u8>> {
        let bytes = fetch(client, &self.asset(&self.listing.name)?, self.listing.size)
            .await?
            .ok_or("Missing update index.")?;
        if bytes.len() != self.listing.size
            || STANDARD.encode(Sha512::digest(&bytes)) != self.listing.sha512
        {
            return Err("Update index verification failed.".into());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    #[test]
    fn signed_fields_match_release_tool() {
        assert_eq!(public_key().unwrap().len(), 32);
        let rng = ring::rand::SystemRandom::new();
        let key =
            Ed25519KeyPair::from_pkcs8(Ed25519KeyPair::generate_pkcs8(&rng).unwrap().as_ref())
                .unwrap();
        let name = format!("update-{PLATFORM}-{ARCH}.index");
        let digest = STANDARD.encode(Sha512::digest(b"index"));
        let canonical = [
            "ludyrudy-update-v1",
            "0.9.1",
            PLATFORM,
            ARCH,
            &name,
            &digest,
            "5",
        ]
        .join("\n");
        let mut file = Listing {
            arch: ARCH.into(),
            name,
            sha512: digest,
            size: 5,
            signature: STANDARD.encode(key.sign(canonical.as_bytes()).as_ref()),
        };
        let public = key.public_key().as_ref();
        verify(public, "0.9.1", &file).unwrap();
        assert!(verify(public, "0.9.2", &file).is_err());
        file.size += 1;
        assert!(verify(public, "0.9.1", &file).is_err());
        assert!(verify(&public_key().unwrap(), "0.9.1", &file).is_err());
    }
    #[test]
    fn channel_never_downgrades_or_accepts_drafts() {
        let release = |tag: &str, draft, prerelease| Release {
            tag_name: tag.into(),
            draft,
            prerelease,
            assets: vec![Asset {
                name: "index".into(),
            }],
        };
        let releases = || {
            vec![
                release("v0.9", false, false),
                release("v1.0.0", false, false),
                release("v2", true, false),
                release("v1.2", false, false),
                release("v1.10", false, true),
                release("v1.2/../file", false, false),
            ]
        };
        assert_eq!(
            candidates(releases(), "1", false, "index").unwrap().len(),
            1
        );
        let nightly = candidates(releases(), "1", true, "index").unwrap();
        assert_eq!(nightly.len(), 2);
        assert_eq!(nightly[0].tag_name, "v1.10");
    }
}
