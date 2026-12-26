//! First-run steps, matching the renderer's onboarding.ts.
use super::*;
use crate::storage::mount_type_available;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum StepState {
    Done,
    Current,
    Upcoming,
    Attention,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Action {
    OpenSettings,
    AddRemote,
    NewMount,
    InstallBackend,
    OpenBrowser,
}
pub(super) struct Step {
    pub title: &'static str,
    pub detail: String,
    pub state: StepState,
    pub action: Option<(Action, String)>,
}

fn daemon_source(daemon: &Value) -> String {
    let name = match (string(&daemon["mode"]), string(&daemon["binarySource"])) {
        ("attached", _) => "External rclone daemon",
        (_, "path") => "System rclone (PATH)",
        (_, "override") => "Custom rclone",
        _ => "Managed rclone",
    };
    match string(&daemon["version"]) {
        "" => name.into(),
        version => format!("{name} {version}"),
    }
}

fn engine(data: &Value, running: bool) -> Step {
    let update = string(&data["prereqs"]["rcloneUpdate"]["state"]);
    let (state, detail, action) = if running {
        (
            StepState::Done,
            format!(
                "{} is running in the background.",
                daemon_source(&data["daemon"])
            ),
            None,
        )
    } else if matches!(update, "checking" | "downloading") {
        (
            StepState::Current,
            "Downloading and verifying rclone…".into(),
            None,
        )
    } else {
        (
            StepState::Attention,
            if update == "error" {
                "Could not install rclone. Retry in Settings → Daemon & Security."
            } else {
                "Install rclone or choose a custom binary in Settings → Daemon & Security."
            }
            .into(),
            Some((Action::OpenSettings, "Open settings".into())),
        )
    };
    Step {
        title: "rclone engine",
        detail,
        state,
        action,
    }
}

fn remote(count: usize, running: bool) -> Step {
    let (state, detail, action) = if count > 0 {
        let noun = if count == 1 { "remote" } else { "remotes" };
        (StepState::Done, format!("{count} {noun} configured."), None)
    } else if running {
        (
            StepState::Current,
            "Link Google Drive, S3, Dropbox, SFTP, or any rclone storage provider.".into(),
            Some((Action::AddRemote, "Add remote".into())),
        )
    } else {
        (
            StepState::Upcoming,
            "Start the rclone engine first, then connect a cloud storage provider.".into(),
            None,
        )
    };
    Step {
        title: "Connect a cloud remote",
        detail,
        state,
        action,
    }
}

fn use_remote(data: &Value, has_remotes: bool) -> Step {
    let backend = &data["prereqs"]["mountBackend"];
    let name = string(&backend["name"]);
    let can_mount = data["daemon"]["attached"] == true
        || backend["available"] == true
        || mount_type_available(data, "nfsmount");
    let install = (!can_mount && !string(&backend["installUrl"]).is_empty())
        .then(|| (Action::InstallBackend, format!("Install {name}")));
    let (detail, action) = match (has_remotes, can_mount, install) {
        (false, _, Some(install)) => (
            format!(
                "Browse files or wrap a remote with encryption anytime. Install {name} to mount remotes as local drives."
            ),
            Some(install),
        ),
        (false, _, None) => (
            "After adding a remote, wrap it with client-side encryption, browse files, or mount it as a local drive.".into(),
            None,
        ),
        (true, true, _) => (
            "Create a mount profile to access your remote as a local drive, or open the file browser."
                .into(),
            Some((Action::NewMount, "New mount".into())),
        ),
        (true, false, Some(install)) => (
            format!(
                "Install {name} to mount your remote as a local drive, or browse files directly."
            ),
            Some(install),
        ),
        (true, false, None) => (
            "Open the file browser to work with files on your connected remote.".into(),
            Some((Action::OpenBrowser, "Open browser".into())),
        ),
    };
    Step {
        title: "Mount a drive or browse files",
        detail,
        state: if has_remotes {
            StepState::Current
        } else {
            StepState::Upcoming
        },
        action,
    }
}

/// The three setup steps, or `None` once setup is complete or its state is unknown.
pub(super) fn steps(data: &Value) -> Option<[Step; 3]> {
    let daemon = &data["daemon"];
    let running = daemon["state"] == "running";
    let count = list(&data["remotes"]).len();
    let mounts = !list(&data["settings"]["mounts"]).is_empty() || !list(&data["mounts"]).is_empty();
    // A stopped daemon has no binary source, so the prerequisite check decides.
    let missing =
        !running && daemon["mode"] == "managed" && data["prereqs"]["rcloneInstalled"] == false;
    let needed = (running && (count == 0 || !mounts)) || (missing && count == 0);
    (data["stale"]["remotes"].is_null() && needed).then(|| {
        [
            engine(data, running),
            remote(count, running),
            use_remote(data, count > 0),
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actions(data: &Value) -> Vec<(StepState, Option<Action>)> {
        steps(data)
            .unwrap()
            .into_iter()
            .map(|s| (s.state, s.action.map(|a| a.0)))
            .collect()
    }

    #[test]
    fn steps_follow_the_daemon_remotes_and_mount_backend() {
        use StepState::*;
        let mut data = json!({
            "daemon":{"state":"stopped","mode":"managed"},"remotes":[],"mounts":[],"settings":{"mounts":[]},
            "prereqs":{"rcloneInstalled":false,"mountBackend":{"available":false,"name":"WinFsp","installUrl":"https://winfsp.dev/"}}
        });
        assert_eq!(
            actions(&data),
            [
                (Attention, Some(Action::OpenSettings)),
                (Upcoming, None),
                (Upcoming, Some(Action::InstallBackend))
            ]
        );
        data["prereqs"]["rcloneUpdate"] = json!({"state":"downloading"});
        assert_eq!(actions(&data)[0], (Current, None));

        data["prereqs"]["mountBackend"]["available"] = json!(true);
        data["daemon"] =
            json!({"state":"running","mode":"managed","binarySource":"path","version":"v1.70"});
        assert_eq!(
            actions(&data),
            [
                (Done, None),
                (Current, Some(Action::AddRemote)),
                (Upcoming, None)
            ]
        );
        assert_eq!(
            steps(&data).unwrap()[0].detail,
            "System rclone (PATH) v1.70 is running in the background."
        );

        data["remotes"] = json!([{"name":"drive"}]);
        assert_eq!(actions(&data)[2], (Current, Some(Action::NewMount)));
        data["prereqs"]["mountBackend"]["available"] = json!(false);
        assert_eq!(actions(&data)[2], (Current, Some(Action::InstallBackend)));
        data["prereqs"]["mountBackend"]["installUrl"] = json!("");
        assert_eq!(actions(&data)[2], (Current, Some(Action::OpenBrowser)));

        data["stale"] = json!({"remotes":"Offline"});
        assert!(steps(&data).is_none());
        data["stale"] = json!({});
        data["settings"]["mounts"] = json!([{"id":"m"}]);
        assert!(steps(&data).is_none());
    }
}
