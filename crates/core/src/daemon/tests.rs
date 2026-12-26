use super::*;
#[tokio::test]
async fn refreshes_changed_session_and_configuration_without_quitting_attached_daemon() {
    let client = Client::demo();
    let status = observe(&client, None).await.unwrap();
    let mut daemon = Daemon {
        client: client.clone(),
        status: status.clone(),
        logs: Logs::default(),
        managed: None,
    };
    assert!(!daemon.refresh_attached().await.unwrap());
    for key in ["sessionId", "configId"] {
        daemon.status[key] = json!("old");
        assert!(daemon.refresh_attached().await.unwrap());
        assert_eq!(daemon.status, status);
    }
    daemon.stop().await;
    assert!(!daemon.refresh_attached().await.unwrap());
    assert!(client.call("core/version", json!({})).await.is_ok());
}
#[test]
fn config_ids_match_electron_profiles() {
    let endpoint = "http://localhost:4321/";
    let leased = Path::new("/leased/rclone.conf");
    assert_eq!(
        config_identity(endpoint, Some(leased), "/leased/rclone.conf")
            .unwrap()
            .as_deref(),
        Some("managed:/leased/rclone.conf")
    );
    assert_eq!(
        config_identity(endpoint, None, "/reported/rclone.conf")
            .unwrap()
            .as_deref(),
        Some(r#"attached:["http://localhost:4321/","/reported/rclone.conf"]"#)
    );
    assert_eq!(
        config_identity(endpoint, None, r"C:\rclone.conf")
            .unwrap()
            .as_deref(),
        Some(r#"attached:["http://localhost:4321/","C:\\rclone.conf"]"#)
    );
    assert!(config_identity(endpoint, None, "").unwrap().is_none());
}
