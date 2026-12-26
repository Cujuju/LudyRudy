use super::*;
fn demo() -> Operations {
    Operations::new(
        Client::demo(),
        crate::demo::status(),
        crate::demo::settings(),
    )
}

#[tokio::test]
async fn submissions_pin_session_and_stop() {
    let mut ops = demo();
    let job = json!(["photos-to-vault",{"dryRun":true}]);
    let run = ops.invoke("runJob", job.clone()).await.unwrap();
    assert_eq!(run["dryRun"], true);
    assert!(ops.invoke("runJob", job).await.is_err());
    ops.invoke("stopJob", json!([run["runId"]])).await.unwrap();
    assert_eq!(
        ops.snapshot().await.unwrap()["jobRuns"][0]["state"],
        "stopped"
    );
    assert!(ops.events.is_empty());
}

#[tokio::test]
async fn changed_session_preserves_inventory_and_refuses_writes() {
    let mut ops = demo();
    let before = ops.snapshot().await.unwrap();
    ops.status["sessionId"] = json!("unexpected");
    let after = ops.invoke("refresh", json!([])).await.unwrap();
    assert_eq!(before["remotes"], after["remotes"]);
    assert!(after["stale"]["remotes"].is_string());
    assert!(ops.invoke("unmountAll", json!([])).await.is_err());
    assert!(
        ops.invoke("runJob", json!(["photos-to-vault"]))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn mounted_profile_conflicts_and_unmount_identity() {
    let mut ops = demo();
    let before = ops.snapshot().await.unwrap();
    let mut duplicate = before["settings"]["mounts"][0].clone();
    duplicate["id"] = Value::Null;
    assert!(
        ops.invoke("saveMountProfile", json!([duplicate]))
            .await
            .is_err()
    );
    assert!(
        ops.invoke("mountProfile", json!(["unbound-mount"]))
            .await
            .is_err()
    );
    assert_eq!(ops.events, [Event::MountFailed("Media Library".into())]);
    let mount = json!([before["mounts"][0]["id"]]);
    ops.invoke("unmount", mount.clone()).await.unwrap();
    assert!(ops.invoke("unmount", mount).await.is_err());
    assert_eq!(ops.snapshot().await.unwrap()["mounts"], json!([]));
    ops.invoke("mountProfile", json!(["personal-vault"]))
        .await
        .unwrap();
    assert_eq!(
        ops.snapshot().await.unwrap()["mounts"][0]["profileId"],
        "personal-vault"
    );
    ops.invoke("mountProfile", json!(["personal-vault"]))
        .await
        .unwrap();
    assert_eq!(
        ops.events,
        [
            Event::MountFailed("Media Library".into()),
            Event::MountReady("Personal Vault".into())
        ]
    );
}

#[tokio::test]
async fn remote_and_entry_guards() {
    let mut ops = demo();
    let dir = json!({"remote":"gdrive","path":""});
    let file = json!({"parent":dir,"name":"schedule.pdf","id":"replaced"});
    assert!(ops.invoke("deleteFile", json!([file])).await.is_err());
    assert!(ops.invoke("deleteRemote", json!(["gdrive"])).await.is_err());
    assert!(
        ops.invoke("mkdir", json!([dir, "../invalid"]))
            .await
            .is_err()
    );
    assert_eq!(
        list(&ops.invoke("browse", json!([dir])).await.unwrap()).len(),
        4
    );
}

#[tokio::test]
async fn attached_bandwidth_does_not_change_managed_settings() {
    let mut ops = demo();
    let original = ops.settings["daemon"]["bwLimit"].clone();
    assert_eq!(
        ops.invoke("bandwidthLimit", json!(["1M"])).await.unwrap(),
        "1Mi"
    );
    assert_eq!(ops.snapshot().await.unwrap()["stats"]["bwLimit"], "1Mi");
    assert_eq!(ops.settings["daemon"]["bwLimit"], original);
}

#[tokio::test]
async fn offline_profile_paths_and_binding_are_owned_by_the_saved_record() {
    let mut settings = crate::demo::settings();
    settings["mounts"][0]["mountPoint"] = json!("/mnt/vault");
    let mut draft = settings["mounts"][0].clone();
    draft["name"] = json!("Renamed vault");
    draft["configId"] = json!("other");
    let saved = offline(&mut settings, "saveMountProfile", &json!([draft]))
        .await
        .unwrap();
    assert_eq!(saved["configId"], "demo");
    assert_eq!(saved["mountPoint"], "/mnt/vault");
    let before = settings.clone();
    draft["mountPoint"] = json!("/mnt/new-vault");
    assert!(
        offline(&mut settings, "saveMountProfile", &json!([draft]))
            .await
            .is_err()
    );
    draft["mountPoint"] = json!("/mnt/vault");
    draft["mountOpts"] = json!({"AllowNonEmpty":"true"});
    assert!(
        offline(&mut settings, "saveMountProfile", &json!([draft]))
            .await
            .is_err()
    );
    assert_eq!(settings, before);
    offline(&mut settings, "deleteMountProfile", &json!([draft["id"]]))
        .await
        .unwrap();
    assert_eq!(list(&settings["mounts"]).len(), 2);
}

#[tokio::test]
async fn offline_job_edits_preserve_host_paths_and_accept_configured_remote_syntax() {
    let mut settings = crate::demo::settings();
    settings["jobs"][0]["source"] = json!("/srv/photos");
    settings["jobs"][0]["destination"] = json!("D:\\archive");
    let mut draft = settings["jobs"][0].clone();
    draft["name"] = json!("Renamed backup");
    draft["configId"] = Value::Null;
    let renamed = offline(&mut settings, "saveJob", &json!([draft]))
        .await
        .unwrap();
    assert_eq!(renamed["configId"], "demo");
    let before = settings.clone();
    for field in ["source", "destination"] {
        for path in [
            "/new",
            "D:\\new",
            "x:ambiguous",
            ":s3,option=value:",
            "bad\nname:path",
        ] {
            let mut changed = draft.clone();
            changed[field] = json!(path);
            assert!(
                offline(&mut settings, "saveJob", &json!([changed]))
                    .await
                    .is_err()
            );
        }
    }
    assert_eq!(settings, before);
    draft["destination"] = json!("vault:backups");
    let updated = offline(&mut settings, "saveJob", &json!([draft]))
        .await
        .unwrap();
    assert_eq!(updated["destination"], "vault:backups");
    assert_eq!(updated["source"], "/srv/photos");
    offline(&mut settings, "deleteJob", &json!([updated["id"]]))
        .await
        .unwrap();
    assert_eq!(list(&settings["jobs"]).len(), 1);
}

#[tokio::test]
async fn offline_rejects_creates_binds_and_ambiguous_ids() {
    let mut settings = crate::demo::settings();
    let mut copy = settings["jobs"][0].clone();
    settings["jobs"].as_array_mut().unwrap().push(copy.clone());
    let before = settings.clone();
    assert!(
        offline(&mut settings, "deleteJob", &json!([copy["id"]]))
            .await
            .is_err()
    );
    assert!(
        offline(&mut settings, "saveJob", &json!([copy]))
            .await
            .is_err()
    );
    assert!(
        offline(&mut settings, "bindProfile", &json!(["job", copy["id"]]))
            .await
            .is_err()
    );
    copy["id"] = Value::Null;
    assert!(
        offline(&mut settings, "saveJob", &json!([copy]))
            .await
            .is_err()
    );
    assert!(
        offline(&mut settings, "deleteMountProfile", &json!(["missing"]))
            .await
            .is_err()
    );
    assert_eq!(settings, before);
}

#[tokio::test]
async fn edit_and_delete_cannot_detach_an_active_run() {
    let mut ops = demo();
    let mut draft = ops.settings["jobs"][0].clone();
    let args = json!([draft["id"]]);
    let run = ops.invoke("runJob", args.clone()).await.unwrap();
    draft["destination"] = json!("vault:new");
    offline(&mut ops.settings, "saveJob", &json!([draft]))
        .await
        .unwrap();
    assert!(ops.invoke("runJob", args.clone()).await.is_err());
    offline(&mut ops.settings, "deleteJob", &args)
        .await
        .unwrap();
    ops.invoke("stopJob", json!([run["runId"]])).await.unwrap();
    assert_eq!(
        ops.snapshot().await.unwrap()["jobRuns"][0]["state"],
        "stopped"
    );
}
