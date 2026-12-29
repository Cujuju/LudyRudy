use std::{
    env, fs,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};

fn resource_compiler() -> PathBuf {
    if let Some(rc) = env::var_os("RC") {
        return rc.into();
    }
    let kits = PathBuf::from(env::var_os("ProgramFiles(x86)").unwrap_or_default())
        .join("Windows Kits/10/bin");
    fs::read_dir(kits)
        .into_iter()
        .flatten()
        .flatten()
        .map(|dir| dir.path().join("x64/rc.exe"))
        .filter(|path| path.is_file())
        .max()
        .unwrap_or_else(|| "rc.exe".into())
}

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// Whether a commit subject matches `FEATURE_SUBJECT` in appVersion.ts.
fn is_feature(subject: &str) -> bool {
    let Some(rest) = subject.strip_prefix("feat") else {
        return false;
    };
    let rest = match rest.strip_prefix('(') {
        Some(scoped) => match scoped.split_once(')') {
            Some((_, rest)) => rest,
            None => return false,
        },
        None => rest,
    };
    rest.strip_prefix('!').unwrap_or(rest).starts_with(':')
}

/// The version from git history, matching `appVersion` in appVersion.ts.
fn git_version() -> Option<String> {
    let log = git(&["log", "--no-merges", "--format=%H %s", "HEAD"])?;
    let features: Vec<&str> = log
        .lines()
        .filter_map(|line| line.split_once(' '))
        .filter(|(_, subject)| is_feature(subject))
        .map(|(hash, _)| hash)
        .collect();
    let mut revisions = String::from("HEAD\n");
    for hash in &features {
        revisions.push_str(&format!("^{hash}\n"));
    }
    // The list grows with history, so it goes through stdin.
    let mut child = Command::new("git")
        .args(["rev-list", "--no-merges", "--count", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    child.stdin.take()?.write_all(revisions.as_bytes()).ok()?;
    let output = child.wait_with_output().ok()?;
    let patches = String::from_utf8(output.stdout).ok()?;
    output
        .status
        .success()
        .then(|| format!("0.{}.{}", features.len(), patches.trim()))
}

/// The commit shown in Settings → About, matching `gitBuild` in appVersion.ts.
fn build_id() -> String {
    // The reflog changes on every commit and checkout.
    if let Some(log) = git(&["rev-parse", "--git-path", "logs/HEAD"]) {
        println!("cargo:rerun-if-changed={log}");
    }
    println!("cargo:rerun-if-changed=src");
    let Some(hash) = git(&["rev-parse", "--short", "HEAD"]) else {
        return "dev".into();
    };
    match git(&["status", "--porcelain"]) {
        Some(changes) if !changes.is_empty() => format!("{hash} (modified)"),
        _ => hash,
    }
}

fn main() {
    // Packaging sets the version. Other builds derive the same one from git.
    let version = env::var("LUDYRUDY_BUILD_VERSION")
        .ok()
        .or_else(git_version)
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").into());
    println!("cargo:rustc-env=LUDYRUDY_VERSION={version}");
    println!("cargo:rustc-env=LUDYRUDY_BUILD_ID={}", build_id());
    println!("cargo:rerun-if-env-changed=LUDYRUDY_BUILD_VERSION");
    println!("cargo:rerun-if-env-changed=RC");
    println!("cargo:rerun-if-changed=../../resources/icon.ico");
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "windows" {
        return;
    }
    assert_eq!(
        version
            .split('.')
            .filter(|n| n.parse::<u16>().is_ok())
            .count(),
        3
    );
    assert_eq!(version.split('.').count(), 3);
    let numeric = version.replace('.', ",");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let script = out.join("app.rc");
    let resource = out.join("app.res");
    fs::write(
        &script,
        format!(
            r#"
1 ICON "../../resources/icon.ico"
1 VERSIONINFO
FILEVERSION {numeric},0
PRODUCTVERSION {numeric},0
FILEOS 0x40004
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "ProductName", "LudyRudy"
      VALUE "FileDescription", "LudyRudy"
      VALUE "CompanyName", "Cuju Ju"
      VALUE "FileVersion", "{version}"
      VALUE "ProductVersion", "{version}"
      VALUE "OriginalFilename", "LudyRudy.exe"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#
        ),
    )
    .unwrap();
    let status = Command::new(resource_compiler())
        .args(["/nologo", "/fo"])
        .arg(&resource)
        .arg(script)
        .status()
        .expect("install the Windows SDK or set RC to rc.exe");
    assert!(
        status.success(),
        "Windows SDK failed to build the LudyRudy resources"
    );
    println!(
        "cargo:rustc-link-arg-bin=ludyrudy-gpui={}",
        resource.display()
    );
}
