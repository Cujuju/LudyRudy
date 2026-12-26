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
    if let Some(previous) = std::env::var_os("LUDYRUDY_TEST_PREVIOUS_PAYLOAD") {
        use std::io::{Read, Seek, SeekFrom};
        let previous = std::path::Path::new(&previous);
        assert!(previous.exists());
        let ranges = seeded.seed(previous, &mut cache).unwrap();
        assert!(!ranges.is_empty(), "Expected a different previous version");
        let mut published = fs::File::open(&pack).unwrap();
        for range in ranges {
            let start = SeekFrom::Start(range.start);
            published.seek(start).unwrap();
            cache.seek(start).unwrap();
            let length = range.end - range.start;
            assert_eq!(
                std::io::copy(&mut (&mut published).take(length), &mut cache).unwrap(),
                length
            );
        }
    } else {
        assert!(seeded.seed(&rebuilt, &mut cache).unwrap().is_empty());
    }
    let installed = tempfile::tempdir().unwrap();
    let copy = tempfile::tempdir_in(installed.path()).unwrap();
    let staged = seeded.rebuild(copy.path(), cache).unwrap();
    seeded.verify(copy.path()).unwrap();
    #[cfg(unix)]
    {
        let target = installed.path().join(staged.file_name().unwrap());
        if staged.is_dir() {
            fs::create_dir(&target).unwrap();
            fs::write(target.join("old"), b"previous bundle").unwrap();
        } else {
            fs::write(&target, b"previous image").unwrap();
        }
        assert!(replace(&staged, &target));
        assert!(!copy.path().exists());
        seeded.verify(installed.path()).unwrap();
    }
    #[cfg(windows)]
    if let Some(output) = std::env::var_os("LUDYRUDY_TEST_INSTALLER") {
        fs::copy(staged, output).unwrap();
    }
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

#[cfg(unix)]
fn replace(staged: &std::path::Path, target: &std::path::Path) -> bool {
    let mut previous = std::process::Command::new("/bin/sh")
        .args(["-c", "exit 0"])
        .spawn()
        .unwrap();
    assert!(previous.wait().unwrap().success());
    install::swap_command(staged, target, false, previous.id())
        .output()
        .unwrap()
        .status
        .success()
}

#[cfg(unix)]
#[test]
fn unix_swap_restores_the_previous_install_when_the_staged_file_disappears() {
    let installed = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir_in(installed.path()).unwrap();
    let target = installed.path().join("LudyRudy's test image");
    let staged = dir.path().join("new image");
    fs::write(&target, b"previous").unwrap();
    assert!(!replace(&staged, &target));
    assert_eq!(fs::read(&target).unwrap(), b"previous");
    fs::write(&staged, b"updated").unwrap();
    assert!(replace(&staged, &target));
    assert_eq!(fs::read(&target).unwrap(), b"updated");
    assert!(!dir.path().exists());
}
