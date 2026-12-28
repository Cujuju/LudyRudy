//! Stop a managed daemon that outlived the app. Its RC credentials prove ownership. Never signal by PID.
use super::{QUIT_TIMEOUT, RETRY, scope, session_id};
use crate::{
    profile::{Orphan, canonical},
    rc::{Client, retryable_mount_error},
};
use serde_json::json;
use std::{path::Path, time::Duration};
use tokio::time::{Instant, sleep};

// rclone can wait 10 seconds for each Windows mount to disappear.
const UNMOUNT_TIMEOUT: Duration = Duration::from_secs(30);
const IN_USE: &str = "Mounts from the previous session are still in use. Close their files, then start the daemon again.";

fn unverified(pid: u32) -> String {
    format!(
        "LudyRudy closed unexpectedly and process {pid} may still be using this rclone config. If that process is rclone, quit it, then start the daemon again."
    )
}

async fn owned(client: &Client, orphan: &Orphan, config: &Path) -> bool {
    let check = async {
        let (_, path) = scope(client, session_id(client).await?).await?;
        let pid = client.call("core/pid", json!({})).await?;
        Ok::<_, String>(pid["pid"] == orphan.pid && canonical(Path::new(&path))? == config)
    };
    check.await.unwrap_or(false)
}

/// Returns true after stopping a daemon left by an earlier session.
pub(super) async fn recover(config: &Path) -> Result<bool, String> {
    let config = canonical(config)?;
    let Some(orphan) = Orphan::find(&config).await? else {
        return Ok(false);
    };
    stop(&orphan, &config).await?;
    Ok(true)
}

async fn unmount(client: &Client, orphan: &Orphan) -> Result<(), String> {
    let deadline = Instant::now() + UNMOUNT_TIMEOUT;
    // After a request timeout, rclone keeps unmounting. Any other error is final.
    let failed = client
        .call("mount/unmountall", json!({}))
        .await
        .is_err_and(|error| !retryable_mount_error(&error));
    loop {
        if let Ok(mounts) = client.call("mount/listmounts", json!({})).await
            && mounts["mountPoints"].as_array().is_none_or(Vec::is_empty)
        {
            return Ok(());
        }
        if failed || orphan.exited() || Instant::now() >= deadline {
            return Err(IN_USE.into());
        }
        sleep(RETRY).await;
    }
}

pub(super) async fn stop(orphan: &Orphan, config: &Path) -> Result<(), String> {
    let pid = orphan.pid;
    let client = orphan
        .rc
        .as_ref()
        .and_then(|(endpoint, auth)| Client::new(endpoint, Some(auth)).ok())
        .ok_or_else(|| unverified(pid))?;
    if !owned(&client, orphan, config).await {
        return if orphan.exited() {
            Ok(())
        } else {
            Err(unverified(pid))
        };
    }
    // Older builds log straight to stderr. On Unix, a write to that closed pipe kills rclone before it unmounts.
    client
        .call("options/set", json!({"main":{"LogLevel":"EMERGENCY"}}))
        .await?;
    unmount(&client, orphan).await?;
    client.call("core/quit", json!({})).await?;
    let deadline = Instant::now() + QUIT_TIMEOUT;
    while !orphan.exited() {
        if Instant::now() >= deadline {
            return Err(unverified(pid));
        }
        sleep(RETRY).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{profile::tests::exited_pid, rc::tests::server};
    use serde_json::Value;

    type Reply = (&'static str, u16, Value);
    fn identity(pid: u32, config: &Path) -> Vec<Reply> {
        let session = ("job/list", 200, json!({"jobids":[],"executeId":"test"}));
        vec![
            session.clone(),
            ("config/paths", 200, json!({"config":config})),
            session,
            ("core/pid", 200, json!({"pid":pid})),
        ]
    }
    async fn run(pid: u32, config: &Path, replies: Vec<Reply>) -> Result<(), String> {
        let (client, task) = server(replies).await;
        let rc = Some((client.endpoint().to_owned(), "user:test".to_owned()));
        let result = stop(&Orphan { pid, rc }, config).await;
        task.await.unwrap();
        result
    }

    #[tokio::test]
    async fn stops_only_a_verified_daemon_with_logs_silenced_before_unmounting() {
        let dir = tempfile::tempdir().unwrap();
        let config = canonical(&dir.path().join("rclone.conf")).unwrap();
        let exited = exited_pid();
        let mut replies = identity(exited, &config);
        replies.extend([
            ("options/set", 200, json!({})),
            ("mount/unmountall", 200, json!({})),
            ("mount/listmounts", 200, json!({"mountPoints":[]})),
            ("core/quit", 200, json!({})),
        ]);
        run(exited, &config, replies).await.unwrap();

        let live = std::process::id();
        let refused = Err(unverified(live));
        let other = dir.path().join("other.conf");
        let denied = vec![("job/list", 401, json!({}))];
        for replies in [identity(exited, &config), identity(live, &other), denied] {
            assert_eq!(run(live, &config, replies).await, refused);
        }
        let unknown = Orphan {
            pid: live,
            rc: None,
        };
        assert_eq!(stop(&unknown, &config).await, refused);
    }

    #[tokio::test]
    async fn keeps_a_daemon_that_still_has_mounts() {
        let dir = tempfile::tempdir().unwrap();
        let config = canonical(&dir.path().join("rclone.conf")).unwrap();
        let live = std::process::id();
        let mut replies = identity(live, &config);
        replies.extend([
            ("options/set", 200, json!({})),
            ("mount/unmountall", 500, json!({"error":"resource busy"})),
            (
                "mount/listmounts",
                200,
                json!({"mountPoints":[{"Fs":"fixture:","MountPoint":"/mnt","MountedOn":"2026-12-27T00:00:00Z"}]}),
            ),
        ]);
        assert_eq!(run(live, &config, replies).await, Err(IN_USE.into()));
    }

    #[tokio::test]
    async fn waits_for_mounts_after_a_lost_unmount_reply() {
        let mounted = json!({"mountPoints":[{"Fs":"fixture:","MountPoint":"/mnt"}]});
        let (client, task) = server(vec![
            ("mount/unmountall", 0, Value::Null),
            ("mount/listmounts", 200, mounted),
            ("mount/listmounts", 200, json!({"mountPoints":[]})),
        ])
        .await;
        let pid = std::process::id();
        unmount(&client, &Orphan { pid, rc: None }).await.unwrap();
        task.await.unwrap();
    }
}
