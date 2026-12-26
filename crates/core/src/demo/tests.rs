use super::*;
use crate::{operations::Operations, rc::Client};

fn demo() -> Operations {
    Operations::new(Client::demo(), status(), settings())
}
#[tokio::test]
async fn no_external_services() {
    let mut engine = demo();
    let snapshot = engine.snapshot().await.unwrap();
    assert_eq!(snapshot["remotes"][0]["name"], "gdrive");
    for method in [
        "startAuth",
        "cancelAuth",
        "authStatus",
        "uploadFiles",
        "downloadFile",
        "revealMount",
    ] {
        assert!(
            engine
                .invoke(method, json!([snapshot["mounts"][0]["id"]]))
                .await
                .is_err(),
            "{method}"
        );
    }
    let result = engine
        .client
        .call(
            "operations/copyfile",
            json!({"srcFs":"file:///outside","dstFs":"gdrive:","_async":false}),
        )
        .await;
    assert!(result.is_err());
    assert!(
        engine
            .client
            .call("unknown/method", json!({}))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn drive_folder_pins_and_file_moves() {
    let mut engine = demo();
    let dir = json!({"remote":"gdrive","id":"2","path":"Photos"});
    let photos = engine.invoke("browse", json!([dir])).await.unwrap();
    assert_eq!(photos[0]["path"], "Photos/reports.zip");
    let entry = json!({"parent":dir,"name":"reports.zip","id":"4"});
    engine
        .invoke("moveFile", json!([entry, "Documents/moved.zip"]))
        .await
        .unwrap();
    assert_eq!(
        engine.invoke("browse", json!([dir])).await.unwrap(),
        json!([])
    );
    let docs = json!({"remote":"gdrive","id":"1","path":"Documents"});
    let entries = engine.invoke("browse", json!([docs])).await.unwrap();
    assert!(
        entries
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["path"] == "Documents/moved.zip")
    );
}
#[tokio::test]
async fn recursive_move_and_purge() {
    let mut engine = demo();
    let root = json!({"remote":"gdrive","path":""});
    let source = json!({"parent":root,"name":"Photos","id":"2"});
    engine
        .invoke("moveDirectory", json!([source, "Pictures"]))
        .await
        .unwrap();
    let entries = engine.invoke("browse", json!([root])).await.unwrap();
    let folder = entries
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["name"] == "Pictures")
        .unwrap();
    let moved = json!({"parent":root,"name":"Pictures","id":folder["id"]});
    engine.invoke("purge", json!([moved])).await.unwrap();
    let folders = engine.invoke("browse", json!([root])).await.unwrap();
    assert!(
        !folders
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["name"] == "Pictures" || v["name"] == "Photos")
    );
}
#[tokio::test]
async fn sync_and_transfer_history() {
    let mut engine = demo();
    let dir = json!({"remote":"gdrive-vault","path":"Archive"});
    assert_eq!(
        engine.invoke("browse", json!([dir])).await.unwrap(),
        json!([])
    );
    engine
        .invoke("runJob", json!(["photos-to-vault",{"dryRun":false}]))
        .await
        .unwrap();
    tokio::time::sleep(JOB_DELAY).await;
    assert_eq!(
        engine.snapshot().await.unwrap()["runs"][0]["state"],
        "finished"
    );
    engine.snapshot().await.unwrap();
    assert!(
        matches!(&engine.events[..], [crate::operations::Event::JobCompleted(name)] if name == engine.settings["jobs"][0]["name"].as_str().unwrap())
    );
    let items = engine.invoke("browse", json!([dir])).await.unwrap();
    assert_eq!(items[0]["name"], "reports.zip");
    assert!(items[0]["encrypted"].is_string());
    let history = engine
        .invoke("completedTransfers", json!([]))
        .await
        .unwrap();
    assert_eq!(history[1]["source"]["target"]["path"], "Photos/reports.zip");
    engine.invoke("resetStats", json!([])).await.unwrap();
    assert_eq!(
        engine
            .invoke("completedTransfers", json!([]))
            .await
            .unwrap(),
        json!([])
    );
}
#[tokio::test]
async fn configuration_and_editor() {
    let mut engine = demo();
    let draft = json!({"name":"memory-test","type":"memory","parameters":{}});
    let outcome = engine.invoke("createRemote", json!([draft])).await.unwrap();
    assert_eq!(outcome["state"], "complete");
    assert!(engine.invoke("createRemote", json!([draft])).await.is_err());
    let update = json!({"name":"gdrive","type":"drive","parameters":{}});
    let mut result = engine
        .invoke("updateRemote", json!([update]))
        .await
        .unwrap();
    for (question, answer) in [
        ("shared-client", true),
        ("refresh-token", false),
        ("shared-drive", false),
    ] {
        assert_eq!(result["question"], question);
        result = engine
            .invoke("continueRemoteConfig", json!([result["id"], answer]))
            .await
            .unwrap();
    }
    assert_eq!(result["state"], "complete");
    engine
        .invoke("deleteRemote", json!(["memory-test"]))
        .await
        .unwrap();
    assert!(
        engine
            .invoke("testRemote", json!(["memory-test"]))
            .await
            .is_err()
    );
}
#[test]
fn bandwidth() {
    assert_eq!(
        transfers::limit("1M:off").unwrap(),
        json!({"rate":"1Mi:off","bytesPerSecondTx":MIB,"bytesPerSecondRx":-1})
    );
    assert!(transfers::limit("1bogus").is_err());
    assert!(transfers::limit("1:2:3").is_err());
}
