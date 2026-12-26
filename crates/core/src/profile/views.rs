//! Native view preferences are separate from daemon settings and Electron's local storage.
use super::{read, write_atomic};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Mutex};

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct ViewState {
    pub page: String,
    pub guide_dismissed: bool,
    pub columns: Option<Vec<String>>,
    pub viewport: Option<Viewport>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Viewport {
    pub scope: String,
    pub remote: String,
    pub path: String,
    pub top: f32,
}

impl Viewport {
    // Config IDs can include an attached daemon URL or a local filesystem path.
    pub fn scope(config: &str) -> Option<String> {
        (!config.is_empty()).then(|| format!("{:x}", Sha256::digest(config.as_bytes())))
    }

    pub fn valid_for(&self, scope: &str, windows: bool) -> bool {
        self.scope == scope
            && self.top.is_finite()
            && self.top >= 0.
            && crate::operations::valid_directory(&self.remote, &self.path, windows)
    }
}

pub struct ViewFile {
    path: PathBuf,
    written: Mutex<u64>,
}

impl ViewFile {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            path: directory.join("gpui-view.json"),
            written: Mutex::new(0),
        }
    }

    pub fn load(&self) -> ViewState {
        read(&self.path)
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    // A delayed scroll write must never replace the final state flushed on quit.
    pub fn save(&self, revision: u64, view: &ViewState) -> Result<(), String> {
        let mut written = self.written.lock().unwrap();
        if revision <= *written {
            return Ok(());
        }
        write_atomic(
            &self.path,
            &serde_json::to_vec(view).map_err(|e| e.to_string())?,
        )?;
        *written = revision;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_writes_cannot_override_close_and_profiles_are_isolated() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let file = ViewFile::new(a.path().into());
        std::fs::write(&file.path, b"{").unwrap();
        assert_eq!(file.load(), ViewState::default());
        let view = ViewState {
            page: "Browser".into(),
            viewport: Some(Viewport {
                scope: Viewport::scope("managed:private-config").unwrap(),
                remote: "photos".into(),
                path: "2026".into(),
                top: 317.5,
            }),
            ..Default::default()
        };
        file.save(2, &view).unwrap();
        file.save(1, &ViewState::default()).unwrap();
        assert!(
            !std::fs::read_to_string(&file.path)
                .unwrap()
                .contains("private-config")
        );
        assert_eq!(ViewFile::new(a.path().into()).load(), view);
        assert_eq!(ViewFile::new(b.path().into()).load(), ViewState::default());
    }

    #[test]
    fn restored_paths_must_be_canonical_and_belong_to_the_current_host() {
        let mut saved = Viewport {
            scope: "original".into(),
            remote: "photos".into(),
            path: String::new(),
            top: 0.,
        };
        assert!(saved.valid_for("original", false));
        assert!(!saved.valid_for("other", false));
        assert!(Viewport::scope("").is_none());
        for path in ["/absolute", "a//b", "../escape", "a/./b", "x\0y"] {
            saved.path = path.into();
            assert!(!saved.valid_for("original", false));
        }
        saved.path = "2026\\archive".into();
        assert!(!saved.valid_for("original", true));
        assert!(saved.valid_for("original", false));
        for offset in [-1., f32::INFINITY, f32::NAN] {
            saved.top = offset;
            assert!(!saved.valid_for("original", false));
        }
    }
}
