//! Kill a real app process and check that its rclone and mount survive until the next launch.
#![cfg(unix)]
use ludyrudy_core::{daemon::Daemon, profile, rc::Client};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

const APP_PROFILE: &str = "LUDYRUDY_TEST_APP_PROFILE";
const TEST: &str = "mount_survives_a_killed_app_until_relaunch";
const MOUNTED: &str = "fixture mounted";
const MOUNT_TYPE: &str = if cfg!(target_os = "macos") {
    "nfsmount"
} else {
    "mount"
};
// Long enough for rclone to log and exit after a copy.
const LOG_SETTLE: Duration = Duration::from_secs(1);

type Test<T = ()> = Result<T, Box<dyn std::error::Error>>;

async fn run_app(profile: &Path) -> Test {
    profile::init_dir(profile.into())?;
    let daemon = Daemon::start().await?;
    daemon
        .client
        .call(
            "mount/mount",
            json!({"fs":"fixture:","mountPoint":profile.join("mount"),"mountType":MOUNT_TYPE}),
        )
        .await?;
    println!("\n{MOUNTED}");
    std::future::pending().await
}

fn session(profile: &Path) -> Test<Client> {
    let file = fs::read_dir(profile)?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .find(|path| path.to_string_lossy().contains("rclone-session-"))
        .ok_or("Missing RC session.")?;
    let saved: Value = serde_json::from_slice(&fs::read(file)?)?;
    Ok(Client::new(
        saved["endpoint"].as_str().unwrap(),
        saved["auth"].as_str(),
    )?)
}

async fn exercise(profile: &Path) -> Test {
    let mut app = Command::new(env::current_exe()?)
        .args(["--ignored", "--exact", TEST, "--nocapture"])
        .env(APP_PROFILE, profile)
        .stdout(Stdio::piped())
        .spawn()?;
    let ready = BufReader::new(app.stdout.take().unwrap())
        .lines()
        .map_while(Result::ok)
        .any(|line| line == MOUNTED);
    app.kill()?;
    app.wait()?;
    assert!(ready, "The app did not mount the fixture.");

    let client = session(profile)?;
    // rclone logs each copy at INFO.
    let copy = json!({"srcFs":"fixture:","srcRemote":"sample.txt","dstFs":"fixture:","dstRemote":"copy.txt"});
    client.call("operations/copyfile", copy).await?;
    tokio::time::sleep(LOG_SETTLE).await;
    let pid = client.call("core/pid", json!({})).await?["pid"].clone();
    let mount = profile.join("mount");
    assert_eq!(fs::read_to_string(mount.join("sample.txt"))?, "mounted");

    let mut daemon = Daemon::start().await?;
    let relaunched = daemon.status["pid"].clone();
    let logs = daemon.logs();
    daemon.stop().await;
    assert_ne!(relaunched, pid);
    // A dead mount fails to list, so this also proves it was detached.
    assert!(fs::read_dir(&mount)?.next().is_none());
    assert!(client.call("core/pid", json!({})).await.is_err());
    // Daemon output still reaches the app through the reopened descriptor.
    assert!(logs.iter().any(|entry| entry["source"] == "rclone"));
    Ok(())
}

#[tokio::test]
#[ignore = "requires RCLONE_CONTRACT_BIN and a working NFS or FUSE mount"]
async fn mount_survives_a_killed_app_until_relaunch() -> Test {
    if let Some(profile) = env::var_os(APP_PROFILE) {
        return run_app(Path::new(&profile)).await;
    }
    let temp = tempfile::tempdir()?;
    let profile = temp.path().canonicalize()?;
    profile::init_dir(profile.clone())?;
    let source = profile.join("source");
    fs::create_dir(&source)?;
    fs::create_dir(profile.join("mount"))?;
    fs::write(source.join("sample.txt"), "mounted")?;
    fs::write(
        profile.join("rclone.conf"),
        format!("[fixture]\ntype = alias\nremote = {}\n", source.display()),
    )?;
    let mut settings = profile::defaults();
    settings["daemon"]["binaryPath"] = json!(env::var("RCLONE_CONTRACT_BIN")?);
    profile::save(&settings)?;
    let result = exercise(&profile).await;
    if result.is_err() {
        // Stop a leftover rclone and detach its mount so the temporary folder can be removed.
        if let Ok(client) = session(&profile) {
            let _ = client.call("mount/unmountall", json!({})).await;
            let _ = client.call("core/quit", json!({})).await;
        }
        let _ = Command::new("umount")
            .arg("-f")
            .arg(profile.join("mount"))
            .status();
    }
    result
}
