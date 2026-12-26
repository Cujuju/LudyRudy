//! Cross-check the native client against the unmodified Electron demo RC server.
use ludyrudy_core::{daemon::Daemon, operations::Operations, profile};
use serde_json::json;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};

#[tokio::test]
#[ignore = "requires Node with TypeScript support and the adjacent Electron reference"]
async fn electron_fixture() {
    let temp = tempfile::tempdir().unwrap();
    profile::init_dir(temp.path().to_owned()).unwrap();
    let script = r#"
        import { startDemoRclone } from './scripts/demo/server.mts';
        const server = await startDemoRclone();
        console.log(JSON.stringify([server.endpoint,server.auth]));
        process.stdin.resume();
        process.stdin.once('end', async () => { await server.close() });
    "#;
    let mut server = Command::new("node")
        .args(["--input-type=module", "-e", script])
        .env_remove("LUDYRUDY_RCLONE_AUTH")
        .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(server.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let (endpoint, auth): (String, String) = serde_json::from_str(&line).unwrap();
    assert!(endpoint.starts_with("http://127.0.0.1:"));
    assert!(Daemon::connect(&endpoint, None).await.is_err());
    let mut daemon = Daemon::connect(&endpoint, Some(&auth)).await.unwrap();
    assert_eq!(daemon.status["version"], "v1.76.1");
    assert!(daemon.status["attached"].as_bool().unwrap());
    let mut ops = Operations::new(
        daemon.client.clone(),
        daemon.status.clone(),
        profile::defaults(),
    );
    let state = ops.snapshot().await.unwrap();
    assert_eq!(state["stale"], json!({}));
    assert_eq!(state["remotes"].as_array().unwrap().len(), 5);
    assert_eq!(state["mounts"][0]["fs"], "gdrive-vault:");
    assert_eq!(
        state["stats"]["transferring"][0]["name"],
        "Photos/field-trip.zip"
    );
    let files = ops
        .invoke("browse", json!([{"remote":"gdrive","path":"Photos"}]))
        .await
        .unwrap();
    assert_eq!(files[0]["name"], "reports.zip");
    let limit = ops.invoke("bandwidthLimit", json!(["5M"])).await.unwrap();
    assert_eq!(limit, "5Mi");
    let completed = ops.invoke("completedTransfers", json!([])).await.unwrap();
    assert_eq!(completed[0]["name"], "Photos/reports.zip");
    daemon.stop().await;
    assert!(
        ops.client.call("core/version", json!({})).await.is_ok(),
        "detaching must leave the external server alive"
    );
    drop(server.stdin.take());
    assert!(server.wait().unwrap().success());
}
