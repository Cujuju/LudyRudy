//! Run rclone's OAuth callback with a disposable, loopback-only identity provider.
use ludyrudy_core::{auth, profile, rc::Client};
use serde_json::json;
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::{sleep, timeout},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_FORM_BYTES: usize = 8 * 1024;
const STATUS_INTERVAL: Duration = Duration::from_millis(50);

async fn exchange(listener: TcpListener) -> Result<()> {
    let (socket, _) = listener.accept().await?;
    let mut request = BufReader::new(socket);
    let mut line = String::new();
    request.read_line(&mut line).await?;
    assert!(line.starts_with("POST /token "));
    let mut length = 0;
    loop {
        line.clear();
        if request.read_line(&mut line).await? == 0 {
            return Err("Incomplete request".into());
        }
        if line == "\r\n" {
            break;
        }
        if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
            length = n.trim().parse()?;
        }
    }
    assert!((1..=MAX_FORM_BYTES).contains(&length));
    let mut body = vec![0; length];
    request.read_exact(&mut body).await?;
    assert!(
        std::str::from_utf8(&body)?
            .split('&')
            .any(|field| field == "code=fixture")
    );
    let reply = json!({"access_token":uuid::Uuid::new_v4().to_string(),"token_type":"Bearer","expires_in":3600}).to_string();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
        reply.len()
    );
    request.get_mut().write_all(response.as_bytes()).await?;
    Ok(())
}

async fn exercise(id: &str, listener: TcpListener) -> Result<()> {
    while auth::status(id)["state"] == "starting" {
        sleep(STATUS_INTERVAL).await;
    }
    let session = auth::status(id);
    let link = reqwest::Url::parse(session["url"].as_str().ok_or("No authorization URL")?)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let response = client.get(link.clone()).send().await?;
    let redirect = reqwest::Url::parse(response.headers()["location"].to_str()?)?;
    assert_eq!(redirect.host_str(), Some("127.0.0.1"));
    assert_eq!(redirect.port(), Some(listener.local_addr()?.port()));
    let state = redirect
        .query_pairs()
        .find(|(k, _)| k == "state")
        .ok_or("Missing state")?
        .1;
    let callback = client
        .get(link.join("/")?)
        .query(&[("state", state.as_ref()), ("code", "fixture")]);
    let (page, token) = tokio::join!(callback.send(), exchange(listener));
    token?;
    assert!(page?.text().await?.contains("Google Drive connected."));
    while auth::status(id)["state"] == "awaiting" {
        sleep(STATUS_INTERVAL).await;
    }
    assert_eq!(auth::status(id)["state"], "completed");
    Ok(())
}

#[tokio::test]
#[ignore = "requires RCLONE_CONTRACT_BIN and rclone's loopback callback port"]
async fn authorize_with_loopback_provider() -> Result<()> {
    let temp = tempfile::tempdir()?;
    profile::init_dir(temp.path().to_path_buf())?;
    let mut settings = profile::defaults();
    settings["daemon"]["binaryPath"] = json!(std::env::var("RCLONE_CONTRACT_BIN")?);
    profile::save(&settings)?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}", listener.local_addr()?);
    let config = json!({"provider":"drive","prefix":"drive","values":{
        "client_id":uuid::Uuid::new_v4().to_string(),"client_secret":uuid::Uuid::new_v4().to_string(),
        "auth_url":format!("{base}/authorize"),"token_url":format!("{base}/token")
    }});
    let session = auth::start(&Client::demo(), &config)?;
    let id = session["id"].as_str().unwrap();
    let result = timeout(Duration::from_secs(20), exercise(id, listener)).await;
    auth::cancel(id).await;
    assert!(auth::status(id).is_null());
    result?
}
