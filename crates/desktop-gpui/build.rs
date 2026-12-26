use std::{env, fs, path::PathBuf, process::Command};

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

fn main() {
    println!("cargo:rerun-if-env-changed=LUDYRUDY_BUILD_VERSION");
    println!("cargo:rerun-if-env-changed=RC");
    println!("cargo:rerun-if-changed=../../resources/icon.ico");
    if env::var("CARGO_CFG_TARGET_OS").unwrap() != "windows" {
        return;
    }
    let version =
        env::var("LUDYRUDY_BUILD_VERSION").unwrap_or_else(|_| env!("CARGO_PKG_VERSION").into());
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
