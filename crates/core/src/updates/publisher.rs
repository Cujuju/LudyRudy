use super::*;
use std::fs;

#[test]
#[ignore = "requires the current native package and built sibling update toolkit"]
fn round_trip_packaged_application() {
    let dir = tempfile::tempdir().unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let ok = std::process::Command::new("node")
        .current_dir(root)
        .arg("scripts/native/update-fixture.mts")
        .arg(dir.path())
        .status()
        .unwrap();
    assert!(ok.success());
    let read = |name: &str| fs::read(dir.path().join(name)).unwrap();
    let manifest: Manifest = serde_json::from_slice(&read("manifest.json")).unwrap();
    assert_eq!(manifest.platform, PLATFORM);
    let file = &manifest.files[0];
    assert_eq!(file.arch, ARCH);
    let key = decode_key(std::str::from_utf8(&read("public.pem")).unwrap()).unwrap();
    verify(&key, &manifest.version, file).unwrap();
    assert!(verify(&public_key().unwrap(), &manifest.version, file).is_err());
    let bytes = read(&file.name);
    assert_eq!(bytes.len(), file.size);
    assert_eq!(STANDARD.encode(Sha512::digest(&bytes)), file.sha512);
    let index = pack::Index::parse(&bytes).unwrap();
    let pack = dir.path().join(&index.pack);
    let dest = tempfile::tempdir().unwrap();
    let rebuilt = index
        .rebuild(dest.path(), fs::File::open(&pack).unwrap())
        .unwrap();
    index.verify(dest.path()).unwrap();
    let mut seeded = pack::Index::parse(&bytes).unwrap();
    let mut cache = tempfile::tempfile().unwrap();
    assert!(seeded.seed(&rebuilt, &mut cache).unwrap().is_empty());
    let copy = tempfile::tempdir().unwrap();
    seeded.rebuild(copy.path(), cache).unwrap();
    seeded.verify(copy.path()).unwrap();
    let exe = if cfg!(target_os = "macos") {
        rebuilt.join("Contents/MacOS/LudyRudy")
    } else {
        rebuilt
    };
    fs::write(exe, b"changed").unwrap();
    assert!(index.verify(dest.path()).is_err());
    fs::write(&pack, b"corrupt").unwrap();
    let broken = tempfile::tempdir().unwrap();
    assert!(
        index
            .rebuild(broken.path(), fs::File::open(pack).unwrap())
            .is_err()
    );
}
