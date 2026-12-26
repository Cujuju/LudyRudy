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
    index.chunks[1].offset += 1;
    assert!(index.validate().is_err());
    index.chunks[1].offset -= 1;
    index.pack = "../update.exe".into();
    assert!(index.validate().is_err());
}
