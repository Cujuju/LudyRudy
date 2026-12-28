//! Exercise the real mount driver with an isolated, read-only local remote.
use ludyrudy_core::{daemon::Daemon, operations::Operations, profile};
use serde_json::json;
use std::{fs, path::Path};

async fn exercise(ops: &mut Operations, point: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut draft = json!({
        "name":"Local mount", "remote":"fixture", "remotePath":"",
        "mountPoint":point, "vfsCacheMode":"off", "readOnly":true
    });
    let mut replacement = json!({"fs":"fixture:","mountPoint":point,"vfsOpt":{"ReadOnly":true}});
    if let Ok(kind) = std::env::var("LUDYRUDY_TEST_MOUNT_TYPE") {
        draft["mountType"] = json!(kind);
        replacement["mountType"] = json!(kind);
    }
    let saved = ops.invoke("saveMountProfile", json!([draft])).await?;
    let id = &saved["id"];
    ops.invoke("mountProfile", json!([id])).await?;
    let snapshot = ops.snapshot().await?;
    let mount = &snapshot["mounts"][0];
    assert_eq!(mount["profileId"], *id);
    assert_eq!(fs::read_to_string(point.join("sample.txt"))?, "mounted");
    assert!(fs::write(point.join("blocked.txt"), "read-only").is_err());
    ops.invoke("mountProfile", json!([id])).await?;
    assert_eq!(ops.snapshot().await?["mounts"], snapshot["mounts"]);
    // Replace the mount outside the app so its ownership record is still cached.
    ops.client
        .call("mount/unmount", json!({"mountPoint":point}))
        .await?;
    assert!(!point.join("sample.txt").exists());
    ops.client.call("mount/mount", replacement).await?;
    assert!(ops.invoke("mountProfile", json!([id])).await.is_err());
    let replacement = ops.snapshot().await?;
    let external = &replacement["mounts"][0];
    assert_ne!(external["id"], mount["id"]);
    assert!(external["profileId"].is_null());
    assert!(ops.invoke("unmount", json!([mount["id"]])).await.is_err());
    ops.invoke("unmount", json!([external["id"]])).await?;
    assert_eq!(ops.snapshot().await?["mounts"], json!([]));
    Ok(())
}

#[tokio::test]
#[ignore = "requires RCLONE_CONTRACT_BIN and a working WinFsp, FUSE or macOS nfsmount installation"]
async fn read_only_mount_round_trip() -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    profile::init_dir(temp.path().to_path_buf())?;
    let source = temp.path().join("source");
    fs::create_dir(&source)?;
    fs::write(source.join("sample.txt"), "mounted")?;
    fs::write(
        temp.path().join("rclone.conf"),
        format!("[fixture]\ntype = alias\nremote = {}\n", source.display()),
    )?;
    let mut settings = profile::defaults();
    settings["daemon"]["binaryPath"] = json!(std::env::var("RCLONE_CONTRACT_BIN")?);
    profile::save(&settings)?;
    let mut daemon = Daemon::start().await?;
    let mut ops = Operations::new(daemon.client.clone(), daemon.status.clone(), settings);
    // The macOS temporary directory is a symlink. rclone tracks the resolved mount point.
    #[cfg(unix)]
    let root = temp.path().canonicalize()?;
    #[cfg(windows)]
    let root = temp.path();
    let result = exercise(&mut ops, &root.join("mount")).await;
    daemon.stop().await;
    result
}
