use super::{RELEASE_TIMEOUT, stable};
use reqwest::{
    Client, StatusCode,
    header::{HeaderMap, LOCATION, RETRY_AFTER},
};
use serde_json::Value;

const RELEASE: &str = "https://api.github.com/repos/rclone/rclone/releases/latest";
const LATEST_SUMS: &str = "https://github.com/rclone/rclone/releases/latest/download/SHA256SUMS";
const VERSION_PREFIX: &str = "https://github.com/rclone/rclone/releases/download/";
const ASSET_PREFIX: &str =
    "https://release-assets.githubusercontent.com/github-production-release-asset/";
const INVALID_RELEASE: &str = "Could not verify the stable rclone release.";

fn valid_digest(d: &str) -> bool {
    d.len() == 64
        && d.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub(super) fn manifest(data: &Value, target: &str) -> Result<(String, String, String), String> {
    let tag = data["tag_name"]
        .as_str()
        .filter(|s| stable(s).is_some())
        .ok_or(INVALID_RELEASE)?;
    if data["prerelease"] != false || data["draft"] != false {
        return Err(INVALID_RELEASE.into());
    }
    let base = format!("rclone-{tag}-{target}");
    let zip = format!("{base}.zip");
    let digest = data["assets"]
        .as_array()
        .and_then(|a| a.iter().find(|v| v["name"] == zip))
        .and_then(|v| v["digest"].as_str())
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| valid_digest(d))
        .ok_or_else(|| format!("Missing SHA-256 for {zip}."))?;
    Ok((tag.into(), base, digest.into()))
}

fn use_checksums(status: StatusCode, headers: &HeaderMap) -> bool {
    status == StatusCode::GATEWAY_TIMEOUT
        || status == StatusCode::TOO_MANY_REQUESTS
        || (status == StatusCode::FORBIDDEN
            && (headers
                .get("x-ratelimit-remaining")
                .is_some_and(|v| v == "0")
                || headers.contains_key(RETRY_AFTER)))
}

pub(super) async fn latest(
    client: &Client,
    target: &str,
) -> Result<(String, String, String), String> {
    let release = client
        .get(RELEASE)
        .timeout(RELEASE_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if use_checksums(release.status(), release.headers()) {
        log::warn!(
            "GitHub API returned {}. Checking the latest rclone release SHA256SUMS.",
            release.status()
        );
        return tokio::time::timeout(RELEASE_TIMEOUT, checksums(client, target))
            .await
            .map_err(|_| "Timed out checking rclone release checksums.")?;
    }
    if !release.status().is_success() {
        return Err(format!(
            "Could not fetch the rclone release ({}).",
            release.status()
        ));
    }
    let data = release.json::<Value>().await.map_err(|_| INVALID_RELEASE)?;
    manifest(&data, target)
}

// Only follow GitHub's latest -> versioned asset -> release CDN chain.
async fn location(client: &Client, url: &str) -> Result<String, String> {
    let reply = client.get(url).send().await.map_err(|_| INVALID_RELEASE)?;
    if reply.status() != StatusCode::FOUND {
        return Err(INVALID_RELEASE.into());
    }
    reply
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(|| INVALID_RELEASE.into())
}

fn version(url: &str) -> Option<&str> {
    url.strip_prefix(VERSION_PREFIX)?
        .strip_suffix("/SHA256SUMS")
        .filter(|tag| stable(tag).is_some())
}

async fn checksums(client: &Client, target: &str) -> Result<(String, String, String), String> {
    let versioned = location(client, LATEST_SUMS).await?;
    let tag = version(&versioned).ok_or(INVALID_RELEASE)?;
    let asset = location(client, &versioned).await?;
    if !asset.starts_with(ASSET_PREFIX) {
        return Err(INVALID_RELEASE.into());
    }
    let response = client
        .get(asset)
        .send()
        .await
        .map_err(|_| INVALID_RELEASE)?;
    if !response.status().is_success() {
        return Err(INVALID_RELEASE.into());
    }
    let sums = response.text().await.map_err(|_| INVALID_RELEASE)?;
    let base = format!("rclone-{tag}-{target}");
    let digest = checksum(&sums, &format!("{base}.zip")).ok_or(INVALID_RELEASE)?;
    Ok((tag.into(), base, digest.into()))
}

fn checksum<'a>(sums: &'a str, zip: &str) -> Option<&'a str> {
    let mut entries = sums
        .lines()
        .filter_map(|line| line.split_once("  "))
        .filter(|(_, name)| *name == zip);
    let (digest, _) = entries.next()?;
    (valid_digest(digest) && entries.next().is_none()).then_some(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_timeout_uses_the_release_asset() {
        assert!(use_checksums(
            StatusCode::GATEWAY_TIMEOUT,
            &HeaderMap::new()
        ));
    }

    #[test]
    fn rate_limits_use_the_release_asset() {
        let mut headers = HeaderMap::new();
        assert!(!use_checksums(StatusCode::FORBIDDEN, &headers));
        assert!(use_checksums(StatusCode::TOO_MANY_REQUESTS, &headers));
        headers.insert("x-ratelimit-remaining", "0".parse().unwrap());
        assert!(use_checksums(StatusCode::FORBIDDEN, &headers));
        assert!(!use_checksums(StatusCode::OK, &headers));
        assert!(!use_checksums(StatusCode::FOUND, &headers));
        headers.clear();
        headers.insert(RETRY_AFTER, "60".parse().unwrap());
        assert!(use_checksums(StatusCode::FORBIDDEN, &headers));
        assert!(!use_checksums(StatusCode::SERVICE_UNAVAILABLE, &headers));
    }

    #[test]
    fn requires_the_official_stable_release_redirect() {
        let url = format!("{VERSION_PREFIX}v1.76.1/SHA256SUMS");
        assert_eq!(version(&url), Some("v1.76.1"));
        for changed in [
            url.replace("github.com", "github.com.example.org"),
            url.replace("rclone/rclone", "other/project"),
            url.replace("v1.76.1", "v1.76.1-beta"),
            url.replace("SHA256SUMS", "other"),
        ] {
            assert_eq!(version(&changed), None);
        }
    }

    #[test]
    fn requires_one_exact_target_and_digest() {
        let zip = "rclone-v1.76.1-osx-arm64.zip";
        let hash = "a".repeat(64);
        let line = format!("{hash}  {zip}");
        let sums = format!("Hash: SHA256\r\n\r\n{line}\r\n");
        assert_eq!(checksum(&sums, zip), Some(hash.as_str()));
        assert_eq!(checksum(&sums, "rclone-v1.76.1-linux-amd64.zip"), None);
        assert_eq!(checksum(&sums, "rclone-v1.76.0-osx-arm64.zip"), None);
        assert_eq!(checksum(&line[1..], zip), None);
        assert_eq!(checksum(&format!("{sums}{line}"), zip), None);
    }

    #[tokio::test]
    #[ignore = "compares live GitHub release API and SHA256SUMS metadata"]
    async fn official_checksums_match_api() -> Result<(), String> {
        let client = Client::builder()
            .user_agent("LudyRudy")
            .redirect(reqwest::redirect::Policy::none())
            .timeout(RELEASE_TIMEOUT)
            .build()
            .unwrap();
        let response = client
            .get(RELEASE)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        let data = response.json::<Value>().await.unwrap();
        let target = super::super::target()?.1;
        assert_eq!(checksums(&client, target).await?, manifest(&data, target)?);
        Ok(())
    }
}
