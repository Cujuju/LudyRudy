use ludyrudy_core::{engine::Engine, profile};
use serde_json::json;

#[tokio::test]
async fn unreadable_profile_never_starts_or_overwrites_data()
-> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    profile::init_dir(temp.path().to_path_buf())?;
    let file = temp.path().join("settings.json");
    std::fs::write(&file, "{")?;
    let mut engine = Engine::new(false)?;
    assert!(!engine.auto_start());
    assert!(engine.start().await.is_err());
    let state = engine.snapshot().await?;
    assert!(
        state["settingsProblem"]
            .as_str()
            .unwrap()
            .contains("settings.json")
    );
    assert_eq!(
        engine.invoke("openPath", json!(["data"])).await?,
        json!(temp.path())
    );
    assert!(
        engine
            .invoke("updateGeneral", json!([{"theme":"dark"}]))
            .await
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&file)?, "{");
    std::fs::write(&file, "{}")?;
    assert!(
        engine
            .invoke("updateGeneral", json!([{"theme":"dark"}]))
            .await
            .is_err()
    );
    let mut restarted = Engine::new(false)?;
    restarted
        .invoke("updateGeneral", json!([{"theme":"light"}]))
        .await?;
    assert_eq!(profile::load()?["general"]["theme"], "light");
    Ok(())
}
