use super::*;
use crate::engine::Engine;
use serde_json::json;

#[test]
fn credentials_are_scoped_to_both_config_and_profile() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let config = first.path().join("rclone.conf");
    let other = first.path().join("other.conf");
    let key = scoped_key(first.path(), &config);
    assert_ne!(key, scoped_key(second.path(), &config));
    assert_ne!(key, scoped_key(first.path(), &other));
    assert!(!electron_record(first.path(), &config));
    let record = format!(
        "rclone-secret-{}",
        digest(config.to_string_lossy().as_bytes())
    );
    for suffix in ["", ".pending"] {
        let path = first.path().join(format!("{record}{suffix}"));
        fs::write(&path, []).unwrap();
        assert!(electron_record(first.path(), &config));
        assert!(!electron_record(second.path(), &config));
        assert!(!electron_record(first.path(), &other));
        fs::remove_file(path).unwrap();
    }
    fs::write(first.path().join("rclone-secret"), []).unwrap();
    assert!(electron_record(first.path(), &config));
    assert!(!electron_record(second.path(), &config));
}

async fn migrate(config: &Path, pass: &str) -> Result<(), String> {
    let original = read(config)?;
    let profile = crate::profile::dir()?;
    let record = profile.join(format!(
        "rclone-secret-{}",
        digest(config.to_string_lossy().as_bytes())
    ));
    let opaque = uuid::Uuid::new_v4();
    write_atomic(&record, opaque.as_bytes())?;
    credentials::store(&key(config)?, None)?;
    let mut engine = Engine::new(false)?;
    let stopped = engine.snapshot().await?;
    assert_eq!(stopped["daemon"]["state"], "stopped");
    assert_eq!(stopped["daemon"]["electronPassword"], true);
    assert_eq!(stopped["daemon"]["requiresPassword"], true);
    let wrong = uuid::Uuid::new_v4().to_string();
    let err = engine
        .invoke("setConfigPassword", json!([wrong, "unlock"]))
        .await
        .unwrap_err();
    assert!(!err.contains(&wrong));
    assert!(password(config)?.is_none());
    assert!(read(config)? == original);
    engine
        .invoke("setConfigPassword", json!([pass, "unlock"]))
        .await?;
    let state = engine.snapshot().await?;
    assert_eq!(state["daemon"]["state"], "stopped");
    assert_eq!(state["daemon"]["requiresPassword"], false);
    assert_eq!(state["daemon"]["electronPassword"], false);
    assert!(password(config)?.as_deref() == Some(pass));
    assert!(read(config)? == original);
    // An unlock requested just before the credential became available must never rotate it.
    assert!(
        engine
            .invoke("setConfigPassword", json!([wrong, "unlock"]))
            .await
            .is_err()
    );
    assert!(password(config)?.as_deref() == Some(pass));
    assert!(read(config)? == original);
    credentials::store(&key(config)?, Some(&wrong))?;
    assert!(engine.start().await.is_err());
    let failed = engine.snapshot().await?;
    assert_eq!(failed["daemon"]["requiresPassword"], true);
    engine
        .invoke("setConfigPassword", json!([pass, "unlock"]))
        .await?;
    let running = engine.snapshot().await?;
    assert_eq!(running["daemon"]["state"], "running");
    assert!(!running.to_string().contains(pass));
    assert!(!running.to_string().contains(&wrong));
    engine.stop().await;
    assert!(read(config)? == original);
    assert_eq!(
        read(&record)?.as_deref(),
        Some(opaque.as_bytes().as_slice())
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires the pinned binary in RCLONE_CONTRACT_BIN and an available OS credential store"]
async fn managed_round_trip() -> Result<(), String> {
    let binary = std::env::var("RCLONE_CONTRACT_BIN").map_err(|e| e.to_string())?;
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    crate::profile::init_dir(temp.path().to_owned())?;
    let mut settings = crate::profile::defaults();
    settings["daemon"]["binaryPath"] = serde_json::json!(binary);
    crate::prereqs::validate(&settings, &serde_json::json!({"binaryPath":binary})).await?;
    let local = crate::prereqs::status(&settings).await;
    assert_eq!(local["rcloneVersion"], "v1.76.1");
    assert_eq!(local["rclonePath"], binary);
    assert!(local["mountBackend"]["available"].is_boolean());
    crate::profile::save(&settings)?;
    let config = canonical(&temp.path().join("rclone.conf"))?;
    write_atomic(&config, b"[fixture]\ntype = local\n")?;
    struct Cleanup(String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = credentials::store(&self.0, None);
            let _ = credentials::store(&format!("{}/pending", self.0), None);
        }
    }
    let _cleanup = Cleanup(key(&config)?);
    assert_eq!(
        ConfigAccess::inspect(&settings, false).await?,
        ConfigAccess::Plain
    );
    let pass = uuid::Uuid::new_v4().to_string();
    let rotated = uuid::Uuid::new_v4().to_string();
    set_password(Some(&pass)).await?;
    migrate(&config, &pass).await?;
    for next in [Some(rotated.as_str()), None] {
        set_password(next).await?;
        assert_eq!(encrypted(&config)?, next.is_some());
        assert!(password(&config)?.as_deref() == next);
        let mut daemon = crate::daemon::Daemon::start().await?;
        assert_eq!(daemon.status["version"], "v1.76.1");
        assert!(!daemon.refresh_attached().await?);
        daemon.verify().await?;
        assert!(Lease::acquire(&config, "encryption").await.is_err());
        let remotes = daemon
            .client
            .call("config/listremotes", serde_json::json!({}))
            .await?;
        assert!(
            remotes["remotes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|name| name == "fixture")
        );
        assert!(
            !daemon
                .logs()
                .iter()
                .any(|entry| entry.to_string().contains(&pass)
                    || entry.to_string().contains(&rotated))
        );
        daemon.stop().await;
        assert_eq!(daemon.status["state"], "stopped");
    }
    let plain = read(&config)?;
    assert!(apply_password(&settings, Some(&pass), true).await.is_err());
    assert_eq!(read(&config)?, plain);
    assert!(password(&config)?.is_none());
    Ok(())
}
#[test]
fn marker_is_a_complete_line_and_password_is_one_line() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("rclone.conf");
    assert!(!encrypted(&path).unwrap());
    fs::write(&path, "# RCLONE_ENCRYPT_V0:\n").unwrap();
    assert!(!encrypted(&path).unwrap());
    fs::write(&path, "# Header\r\nRCLONE_ENCRYPT_V0:\r\n").unwrap();
    assert!(encrypted(&path).unwrap());
    for invalid in [" ", "line\nbreak", "n\0ul"] {
        assert!(validate(Some(invalid)).is_err())
    }
}
