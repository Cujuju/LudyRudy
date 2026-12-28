use super::*;
#[test]
fn permanent_mount_failures_override_retry_signals() {
    for (code, error, retry) in [
        (500, "lookup cloud: no such host", true),
        (429, "", true),
        (503, "googleapi: Error 403: connection reset", false),
        (500, "invalid_grant: i/o timeout", false),
        (503, "invalid mount type", false),
        (503, "directory not found", false),
    ] {
        assert_eq!(response::transient_mount(code, error), retry);
    }
}
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[test]
fn endpoint_rules_are_applied_before_connections() {
    for endpoint in [
        "http://host",
        "http://127.example.org",
        "http://localhost.example.org",
        "https://u:p@host",
        "https://host/?query",
        "https://host/#fragment",
        "file:///tmp",
    ] {
        assert!(
            Client::new(endpoint, Some("user:value")).is_err(),
            "{endpoint}"
        );
    }
    for endpoint in [
        "http://127.1.2.3",
        "http://localhost",
        "http://[::1]",
        "https://host",
    ] {
        assert!(Client::new(endpoint, Some("user:value")).is_ok());
    }
    assert!(Client::new("https://host", Some("invalid")).is_err());
    assert_eq!(
        Client::new("https://host/rc///", None).unwrap().endpoint(),
        "https://host/rc/"
    );
}

/// Closes the connection without replying when the status code is 0.
pub(crate) async fn server(
    replies: Vec<(&'static str, u16, Value)>,
) -> (Client, tokio::task::JoinHandle<()>) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = Client::new(
        &format!("http://{}/base/", server.local_addr().unwrap()),
        Some("user:test"),
    )
    .unwrap();
    let task = tokio::spawn(async move {
        for (method, code, data) in replies {
            let (mut socket, _) = server.accept().await.unwrap();
            let mut bytes = Vec::new();
            while !bytes.ends_with(b"\r\n\r\n") {
                bytes.push(socket.read_u8().await.unwrap())
            }
            let header = String::from_utf8(bytes).unwrap().to_lowercase();
            assert!(header.starts_with(&format!("post /base/{method} ")));
            assert!(header.contains("authorization: basic "));
            let length = header
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            let mut body = vec![0; length];
            socket.read_exact(&mut body).await.unwrap();
            let params: Value = serde_json::from_slice(&body).unwrap();
            if method == "operations/copyfile" {
                assert_eq!(params["_async"], true)
            }
            if method == "options/set" {
                assert_eq!(params["main"]["LogLevel"], "EMERGENCY")
            }
            if code == 0 {
                continue;
            }
            let json = data.to_string();
            let reply = format!(
                "HTTP/1.1 {code} Response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                json.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    (client, task)
}

#[tokio::test]
async fn refuses_foreign_and_malformed_methods_and_redacts_responses() {
    let (client, task) = server(vec![
        ("config/update", 500, json!({"error":"raw","input":"raw"})),
        ("config/listremotes", 200, json!({"remotes":[1]})),
    ])
    .await;
    for method in ["//example.com", "../escape", "https://other", "rc/noop?x"] {
        assert!(client.call(method, json!({})).await.is_err());
    }
    let error = client.call("config/update", json!({})).await.unwrap_err();
    assert_eq!(error, "rclone config/update returned HTTP 500.");
    assert!(client.call("config/listremotes", json!({})).await.is_err());
    task.await.unwrap();
}

#[tokio::test]
async fn file_jobs_must_finish_in_original_session() {
    let (client, task) = server(vec![
        (
            "operations/copyfile",
            200,
            json!({"jobid":2,"executeId":"original"}),
        ),
        (
            "job/status",
            200,
            json!({"executeId":"replacement","finished":true,"success":true}),
        ),
    ])
    .await;
    let error = client
        .call("operations/copyfile", json!({}))
        .await
        .unwrap_err();
    assert!(error.contains("daemon session"));
    task.await.unwrap()
}

#[tokio::test]
async fn identity_probe_brackets_configuration_with_matching_sessions() {
    let (client, task) = server(vec![
        (
            "core/version",
            200,
            json!({"version":"v1.76.1","os":"windows"}),
        ),
        ("job/list", 200, json!({"jobids":[],"executeId":"test"})),
        ("config/paths", 200, json!({"config":"rclone.conf"})),
        (
            "job/list",
            200,
            json!({"jobids":[],"executeId":"replacement"}),
        ),
    ])
    .await;
    let first = client.call("core/version", json!({})).await.unwrap();
    assert_eq!(first["version"], "v1.76.1");
    let result = crate::daemon::verify(
        &client,
        &json!({"configPath":"rclone.conf","sessionId":"test"}),
    )
    .await;
    assert!(result.is_err());
    task.await.unwrap()
}
