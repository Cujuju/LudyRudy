//! Exercise persisted runs against a disposable, managed rclone and local directories.
use ludyrudy_core::{daemon::Daemon, operations::Operations, profile};
use serde_json::{Value, json};
use std::{fs, time::Duration};

async fn result(ops: &mut Operations, id: &Value) -> Result<Value, String> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let state = ops.snapshot().await?;
            let run = &state["runs"][0];
            assert_eq!(run["runId"], *id);
            if !run["finishedAt"].is_null() {
                return Ok(run.clone());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .map_err(|_| "Local transfer did not finish.")?
}

#[tokio::test]
#[ignore = "requires rclone v1.76.1 in RCLONE_CONTRACT_BIN"]
async fn dry_run_then_copy_and_restore() -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    profile::init_dir(temp.path().to_path_buf())?;
    let source = temp.path().join("source");
    let destination = temp.path().join("destination");
    fs::create_dir(&source)?;
    fs::create_dir(&destination)?;
    fs::write(source.join("included.txt"), "round trip")?;
    fs::write(source.join("excluded.bak"), "excluded")?;
    fs::write(temp.path().join("rclone.conf"), "[fixture]\ntype = local\n")?;
    let mut settings = profile::defaults();
    settings["daemon"]["binaryPath"] = json!(std::env::var("RCLONE_CONTRACT_BIN")?);
    profile::save(&settings)?;
    let mut daemon = Daemon::start().await?;
    let session = || {
        Operations::new(
            daemon.client.clone(),
            daemon.status.clone(),
            profile::load().unwrap(),
        )
    };
    let mut ops = session();
    let state = ops.snapshot().await?;
    assert_eq!(state["remotes"][0]["name"], "fixture");
    assert_eq!(state["stale"], json!({}));
    let job=ops.invoke("saveJob",json!([{"source":source,"destination":destination,"name":"Local copy","mode":"copy","enabled":true,"dryRunDefault":true,"excludes":["*.bak"]}])).await?;
    profile::save(&ops.settings)?;
    let dry = ops.invoke("runJob", json!([job["id"]])).await?;
    assert_eq!(result(&mut ops, &dry["runId"]).await?["state"], "finished");
    assert!(!destination.join("included.txt").exists());
    let copy = ops
        .invoke("runJob", json!([job["id"],{"dryRun":false}]))
        .await?;
    drop(ops);
    let mut restored = session();
    assert_eq!(
        result(&mut restored, &copy["runId"]).await?["state"],
        "finished"
    );
    assert_eq!(
        fs::read_to_string(destination.join("included.txt"))?,
        "round trip"
    );
    assert!(!destination.join("excluded.bak").exists());
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(temp.path().join("job-runs.json"))?)?,
        json!([])
    );
    let history = restored.invoke("completedTransfers", json!([])).await?;
    assert!(
        history
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["name"] == "included.txt")
    );
    daemon.stop().await;
    Ok(())
}
