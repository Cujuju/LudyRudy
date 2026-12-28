use super::*;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

fn test_index() -> Index {
    let contents = [b"reuse".as_slice(), b"next"];
    let mut offset = 0;
    let mut chunks = vec![];
    let mut entries = vec![];
    for (i, data) in contents.iter().enumerate() {
        chunks.push(Chunk {
            hash: STANDARD.encode(Sha256::digest(data)),
            offset,
            length: data.len(),
            size: data.len(),
            compressed: false,
            local: None,
        });
        entries.push(Entry {
            path: format!("file{i}"),
            mode: 0o644,
            body: Body::File {
                chunks: vec![i],
                size: data.len() as u64,
                sha512: STANDARD.encode(Sha512::digest(data)),
            },
        });
        offset += data.len() as u64;
    }
    Index {
        format: 1,
        chunking: json!(null),
        pack: "update.pack".into(),
        chunks,
        entries,
    }
}

#[tokio::test]
async fn failed_install_preserves_the_daemon_connection_policy() {
    use crate::{engine::Engine, updates::install::apply};
    let mut engine = Engine::new(true).unwrap();
    engine.start().await.unwrap();
    let index = test_index();
    let dir = tempfile::tempdir().unwrap();
    let before = engine.snapshot().await.unwrap()["logs"].clone();
    assert!(
        apply(&mut engine, &index, dir.path(), || panic!(
            "missing payload"
        ))
        .await
        .is_err()
    );
    assert_eq!(engine.snapshot().await.unwrap()["logs"], before);

    let mut pack = tempfile::tempfile().unwrap();
    pack.write_all(b"reusenext").unwrap();
    index.rebuild(dir.path(), pack).unwrap();
    let fail = || Err("Installer launch failed".to_string());
    assert_eq!(
        apply(&mut engine, &index, dir.path(), fail)
            .await
            .unwrap_err(),
        "Installer launch failed"
    );
    assert!(engine.client().is_some());
    assert!(
        engine.snapshot().await.unwrap()["logs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|log| log["message"] == "Disconnected from rclone.")
    );
    apply(&mut engine, &index, dir.path(), || Ok(()))
        .await
        .unwrap();
    assert!(engine.client().is_none());
    assert!(apply(&mut engine, &index, dir.path(), fail).await.is_err());
    assert!(engine.client().is_none());
}

#[tokio::test]
async fn only_download_missing_bytes_and_reject_wrong_offsets() {
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/pack", server.local_addr().unwrap());
    let serve = tokio::spawn(async move {
        for range in ["5-8", "0-3"] {
            let (stream, _) = server.accept().await.unwrap();
            let mut socket = BufReader::new(stream);
            let mut line = String::new();
            let mut correct = false;
            loop {
                line.clear();
                assert!(socket.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                correct |= line.trim().eq_ignore_ascii_case("range: bytes=5-8");
            }
            assert!(correct);
            let response = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {range}/9\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnext"
            );
            socket
                .get_mut()
                .write_all(response.as_bytes())
                .await
                .unwrap();
        }
    });
    let client = Client::builder().no_proxy().build().unwrap();
    let seed = tempfile::NamedTempFile::new().unwrap();
    fs::write(seed.path(), b"reuse").unwrap();
    for success in [true, false] {
        let mut index = test_index();
        let mut pack = tempfile::tempfile().unwrap();
        let ranges = index.seed(seed.path(), &mut pack).unwrap();
        assert_eq!(ranges.len(), 1);
        assert_eq!(ranges[0], 5..9);
        let result = index.fill(&client, &url, pack, ranges, |_| {}).await;
        if success {
            let copy = tempfile::tempdir().unwrap();
            index.rebuild(copy.path(), result.unwrap()).unwrap();
            index.verify(copy.path()).unwrap();
        } else {
            assert!(result.unwrap_err().contains("range response"));
        }
    }
    serve.await.unwrap();
}

#[test]
fn changed_chunks_may_be_packed_before_reused_chunks() {
    let mut index = test_index();
    index.chunks[0].offset = 4;
    index.chunks[1].offset = 0;
    assert_eq!(index.size(), 9);
    let seed = tempfile::NamedTempFile::new().unwrap();
    fs::write(seed.path(), b"reuse").unwrap();
    let mut pack = tempfile::tempfile().unwrap();
    let ranges = index.seed(seed.path(), &mut pack).unwrap();
    assert_eq!(ranges.len(), 1);
    assert_eq!(ranges[0], 0..4);

    let mut index = test_index();
    index.chunks[0].offset = 4;
    index.chunks[1].offset = 0;
    let ranges = index.seed(Path::new("missing"), &mut pack).unwrap();
    assert_eq!(ranges.len(), 1);
    assert_eq!(ranges[0], 0..9);
    let mut pack = tempfile::tempfile().unwrap();
    pack.write_all(b"nextreuse").unwrap();
    let dir = tempfile::tempdir().unwrap();
    index.rebuild(dir.path(), pack).unwrap();
    index.verify(dir.path()).unwrap();
    assert_eq!(fs::read(dir.path().join("file0")).unwrap(), b"reuse");
}

#[test]
fn index_rejects_non_contiguous_offsets_and_parent_paths() {
    let mut index = test_index();
    index.chunking = json!({"algorithm":"gear-cdc-v1","min":delta::MIN_CHUNK,"avg":delta::AVG_CHUNK,"max":MAX_CHUNK});
    if cfg!(target_os = "macos") {
        for entry in &mut index.entries {
            entry.path = format!("LudyRudy.app/{}", entry.path);
        }
        index.entries.insert(
            0,
            Entry {
                path: "LudyRudy.app".into(),
                mode: 0o755,
                body: Body::Dir,
            },
        );
    } else {
        index.pack = if cfg!(windows) {
            "update.exe"
        } else {
            "update.AppImage"
        }
        .into();
        index.entries.truncate(1);
        index.entries[0].path = index.pack.clone();
        index.entries[0].body = Body::File {
            size: 9,
            chunks: vec![0, 1],
            sha512: STANDARD.encode(Sha512::digest(b"reusenext")),
        };
    }
    index.validate().unwrap();
    let original_mode = index.entries[0].mode;
    index.entries[0].mode |= 0o4000;
    assert!(index.validate().is_err());
    index.entries[0].mode = original_mode;
    index.chunks[1].offset += 1;
    assert!(index.validate().is_err());
    index.chunks[1].offset -= 1;
    let offsets = [index.chunks[0].offset, index.chunks[1].offset];
    index.chunks[0].offset = index.chunks[1].size as u64;
    index.chunks[1].offset = 0;
    index.validate().unwrap();
    index.chunks[0].offset -= 1;
    assert!(index.validate().is_err());
    [index.chunks[0].offset, index.chunks[1].offset] = offsets;
    index.pack = "../update.exe".into();
    assert!(index.validate().is_err());
}

#[cfg(unix)]
#[test]
fn verify_rechecks_permissions_even_when_contents_are_unchanged() {
    use std::os::unix::fs::PermissionsExt;
    let index = test_index();
    let dir = tempfile::tempdir().unwrap();
    let mut pack = tempfile::tempfile().unwrap();
    pack.write_all(b"reusenext").unwrap();
    let file = index.rebuild(dir.path(), pack).unwrap();
    index.verify(dir.path()).unwrap();
    let mode = file.metadata().unwrap().permissions().mode() & PERMISSION_BITS;
    #[cfg(target_os = "linux")]
    assert_eq!(mode, 0o755);
    #[cfg(target_os = "macos")]
    assert_eq!(mode, index.entries[0].mode);
    for changed in [mode ^ 0o100, mode | 0o4000] {
        fs::set_permissions(&file, fs::Permissions::from_mode(changed)).unwrap();
        assert!(index.verify(dir.path()).is_err());
    }
}
