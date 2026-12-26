use super::*;
use crate::engine::Engine;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tempfile::TempDir;

pub struct Staged {
    dir: TempDir,
    file: PathBuf,
    index: pack::Index,
    #[cfg(unix)]
    target: PathBuf,
}

#[cfg(unix)]
fn destination() -> Result<PathBuf> {
    #[cfg(target_os = "linux")]
    let path = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .ok_or("Run the installed AppImage to update LudyRudy.")?;
    #[cfg(target_os = "macos")]
    let path = {
        let exe = std::env::current_exe().map_err(io_error)?;
        exe.ancestors()
            .nth(3)
            .filter(|p| {
                p.extension().is_some_and(|ext| ext == "app")
                    && !p.to_string_lossy().contains("/AppTranslocation/")
            })
            .ok_or("Move LudyRudy to Applications before updating.")?
            .to_owned()
    };
    Ok(path)
}

pub fn available() -> Result<()> {
    #[cfg(unix)]
    destination()?;
    Ok(())
}

impl Update {
    pub async fn download(&self, progress: impl Fn(u8)) -> Result<Staged> {
        let client = client()?;
        let index = pack::Index::parse(&self.index(&client).await?)?;
        #[cfg(unix)]
        let target = destination()?;
        #[cfg(unix)]
        let parent = target
            .parent()
            .ok_or("Missing application directory.")?
            .to_owned();
        #[cfg(windows)]
        let parent = crate::profile::dir()?.join("updates");
        std::fs::create_dir_all(&parent).map_err(io_error)?;
        let dir = tempfile::Builder::new()
            .prefix(".ludyrudy-update-")
            .tempdir_in(&parent)
            .map_err(io_error)?;
        #[cfg(windows)]
        let source = std::env::current_exe()
            .map_err(io_error)?
            .with_file_name("update-seed.bin");
        #[cfg(unix)]
        let source = target.clone();
        let mut pack = tempfile::tempfile_in(dir.path()).map_err(io_error)?;
        let url = self.asset(&index.pack)?;
        let (index, pack, ranges) = tokio::task::spawn_blocking(move || {
            let mut index = index;
            let ranges = index.seed(&source, &mut pack)?;
            Ok::<_, String>((index, pack, ranges))
        })
        .await
        .map_err(|e| e.to_string())??;
        let pack = index.fill(&client, &url, pack, ranges, progress).await?;
        #[cfg(target_os = "macos")]
        let version = self.version.clone();
        tokio::task::spawn_blocking(move || {
            let file = index.rebuild(dir.path(), pack)?;
            #[cfg(target_os = "macos")]
            {
                let plist =
                    std::fs::read_to_string(file.join("Contents/Info.plist")).map_err(io_error)?;
                if !file.join("Contents/MacOS/LudyRudy").is_file()
                    || !plist.contains(&format!("<string>{version}</string>"))
                {
                    return Err(
                        "The bundle does not match the expected application version.".to_owned(),
                    );
                }
            }
            Ok(Staged {
                dir,
                file,
                index,
                #[cfg(unix)]
                target,
            })
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

impl Staged {
    pub async fn install(self, engine: &mut Engine, relaunch: bool) -> Result<()> {
        apply(engine, &self.index, self.dir.path(), || {
            self.launch(relaunch)
        })
        .await?;
        // The detached installer still needs the verified payload after the application exits.
        let _ = self.dir.keep();
        Ok(())
    }

    fn launch(&self, relaunch: bool) -> Result<()> {
        #[cfg(windows)]
        install_windows(&self.file, relaunch)?;
        #[cfg(unix)]
        launch(&mut swap_command(
            &self.file,
            &self.target,
            relaunch,
            std::process::id(),
        ))
        .map_err(io_error)?;
        Ok(())
    }
}

pub(super) async fn apply(
    engine: &mut Engine,
    index: &pack::Index,
    dir: &Path,
    launch: impl FnOnce() -> Result<()>,
) -> Result<()> {
    // Reject damaged downloads before interrupting mounts. Recheck because shutdown can take time.
    index.verify(dir)?;
    let connected = engine.client().is_some();
    engine.stop().await;
    if let Err(error) = index.verify(dir).and_then(|_| launch()) {
        if connected && let Err(reconnect) = engine.start().await {
            return Err(format!(
                "{error} Could not reconnect to rclone. {reconnect}"
            ));
        }
        return Err(error);
    }
    Ok(())
}

fn launch(command: &mut Command) -> std::io::Result<()> {
    command
        .env_remove(crate::profile::AUTH_ENV)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
}

#[cfg(windows)]
fn install_windows(file: &Path, relaunch: bool) -> Result<()> {
    let mut args = vec!["--updated", "/S"];
    if relaunch {
        args.push("--force-run")
    }
    match launch(Command::new(file).args(&args)) {
        Err(error) if error.raw_os_error() == Some(740) => {
            let exe = std::env::current_exe().map_err(io_error)?;
            let helper = exe.with_file_name("resources").join("elevate.exe");
            launch(Command::new(helper).arg(file).args(args)).map_err(io_error)
        }
        result => result.map_err(io_error),
    }
}

#[cfg(unix)]
pub(super) fn swap_command(file: &Path, target: &Path, relaunch: bool, pid: u32) -> Command {
    // Positional arguments keep paths out of the shell program. Stage on the same filesystem.
    const SWAP: &str = r#"
set -eu
while kill -0 "$1" 2>/dev/null; do sleep 0.1; done
dir=$(dirname "$2")
mv "$3" "$dir/previous"
if ! mv "$2" "$3"; then mv "$dir/previous" "$3"; exit 1; fi
rm -rf "$dir/previous"
rmdir "$dir"
if [ "$4" = yes ]; then
  if [ "$5" = darwin ]; then exec /usr/bin/open "$3"; else exec "$3"; fi
fi
"#;
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", SWAP, "ludyrudy-update"])
        .arg(pid.to_string())
        .arg(file)
        .arg(target)
        .arg(if relaunch { "yes" } else { "no" })
        .arg(PLATFORM);
    command
}
