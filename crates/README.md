# LudyRudy native desktop

The Rust + GPUI desktop is LudyRudy's primary application and release target. The legacy Electron app (`src/`), its `:electron` scripts, and its tests are **deprecated** and remain in-tree as a reference. Follow [#260](https://github.com/Cujuju/LudyRudy/issues/260) for remaining cross-platform verification items.

## Run

Run these commands from the repository root with the Rust toolchain pinned in CI.

```powershell
rustup toolchain install 1.100.1 --profile minimal --component rustfmt,clippy
cargo +1.100.1 build --workspace --release --locked
cargo +1.100.1 run --release --locked -p ludyrudy-gpui -- --demo
```

Demo mode creates a temporary profile and routes calls to in-memory fixtures. It needs no Node process, rclone installation, account, or mount driver. Restarting the demo daemon keeps edits until the app exits.

**Use a separate profile when trying real operations.** Without an override the release build uses the same application data directory as Electron. Each frontend has its own instance lock. Avoid running them against the same profile concurrently. When an encrypted profile has an Electron safeStorage record, enter its password once under Settings → Daemon & Security. GPUI verifies a temporary copy, stores the password in the OS credential store and leaves the original encrypted configuration and Electron record in place.

```powershell
$profilePath = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString())
cargo +1.100.1 run --release --locked -p ludyrudy-gpui -- "--user-data-dir=$profilePath"
```

Managed startup locates rclone or downloads a stable release, verifies its SHA-256 digest, extracts the executable with system tar.exe on Windows or unzip on macOS and Linux, and verifies its version. The rclone update action applies on the next start.

For attachment, add `--rclone-endpoint=<url>` after the Cargo argument separator. Supply Basic credentials in `LUDYRUDY_RCLONE_AUTH` through the process environment. Authenticated non-loopback connections require HTTPS. Detaching leaves the external daemon running.

The native profile stores the last page, setup guide dismissal, Browser columns and the last loaded folder's scroll position in `gpui-view.json`. Folder restoration requires the same rclone configuration and a matching remote. The file contains the remote name and folder path in plain text. Filters, provider IDs and credentials stay out of the file. Demo runs use a disposable profile.

## Workspace

- [core](core) owns the RC transport, managed process and installation, OAuth, profile and OS credentials, inventory, mounts, file operations, jobs, and fixtures. It has no GPUI dependency.
- [desktop-gpui](desktop-gpui) owns the GPUI views, Tokio bridge, tray, window placement, input handling and accessibility roles. Shared brand and provider SVGs are embedded at build time. Lucide attribution is in [the icon license](desktop-gpui/src/LICENSE-lucide).

## Packaging and updates

Run `pnpm package:native` to compile a versioned release and build the native platform installers in `dist`. Packaging uses Rust 1.100.1 and the project's Node toolchain. The existing installer builder wraps a prebuilt Rust payload. Neither Electron nor rclone ships in the native app. The Windows installer retains its own bytes as the seed for incremental updates. Linux uses the current AppImage and macOS uses the installed bundle.

The Rust updater checks the selected stable or nightly feed, verifies the Ed25519 listing, authenticates the Brotli index and downloads only missing ranges. It verifies chunks and reconstructed files before handing off to NSIS or replacing the Unix app on exit. The publisher's signing key is separate from OS code signing. The demo and unversioned Cargo builds disable app updates.

## Verification

```powershell
cargo +1.100.1 fmt --all -- --check
cargo +1.100.1 check --workspace --locked
cargo +1.100.1 clippy --workspace --all-targets --locked -- -D warnings
cargo +1.100.1 test --workspace --locked
```

The opt-in integration checks use temporary directories. Set `RCLONE_CONTRACT_BIN` to the absolute path of rclone v1.76.1. The managed encryption test needs an available OS credential store. The installer test contacts GitHub and downloads a real archive. The cross-implementation test launches the original Node demo server on loopback. The update test needs a current native package and the sibling toolkit's built `@cujuju/electron-updates` package. It signs with a disposable key and never runs the installer.

```powershell
cargo +1.100.1 test -p ludyrudy-core --locked -- --ignored
```

The read-only mount test needs WinFsp or FUSE. On macOS, set `LUDYRUDY_TEST_MOUNT_TYPE=nfsmount` to run it without FUSE. It mounts a temporary alias, replaces it outside LudyRudy and checks that the old mount ID cannot unmount the replacement. The OAuth test runs real rclone against a loopback provider with disposable credentials. It needs the rclone callback port and does not contact a cloud account.

The package test replaces a temporary app bundle or AppImage on Unix. Set `LUDYRUDY_TEST_PREVIOUS_PAYLOAD` to an absolute path to a previous installer, AppImage or bundle to exercise reconstruction across versions. On Windows, pull request CI builds the Electron reference as version 0.0.0, installs it on a disposable runner, applies the reconstructed native installer and verifies the executable and update seed. It also checks that Electron files are gone. The local Rust test does not run NSIS.

On a Windows desktop with a GPU, this test opens all three notification styles over a hidden main window and checks the native bounds, visibility, and foreground window.

```powershell
cargo +1.100.1 test -p ludyrudy-gpui --locked windows_popup_does_not_activate -- --ignored
```

On Linux with X11 and SHAPE 1.1, this test opens two notices and queries the X server for the popup's input rectangles.

```sh
env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 cargo +1.100.1 test -p ludyrudy-gpui --locked x11_notice_input_region -- --ignored
```

Run `pnpm smoke:native` to render all six pages with a disposable profile. On macOS it also opens each notification style with the app shown and hidden, and checks the native bounds, focus and hit testing. Hit tests need an unlocked screen. Set `LUDYRUDY_SMOKE_POINTER=1` to also move the real pointer over a gap and click a card, as CI does.

For PNGs, run the following in a fresh PowerShell session. Use 100% display scaling on Windows to match [the bundled references](../docs/images).

```powershell
$env:LUDYRUDY_CAPTURES = Join-Path (Get-Location) 'target/captures'
cargo +1.100.1 run --locked -p ludyrudy-gpui --features captures -- --smoke
```

- By default, the run saves 10 PNGs covering five pages in Tonal and Light. Set `LUDYRUDY_REFERENCE_IMAGES` to override the `docs/images` reference folder. Appearance uses a height of 987 pixels at 100% scaling.
- Set `LUDYRUDY_SURFACES` to a separate folder of extra Electron references before running to expand the set to 76 PNGs, including dialogs, other themes, onboarding and notices. An empty folder also enables the extra captures.
- Keep output separate from both reference folders. Missing files skip only that comparison. Matching filenames with different dimensions fail the run. Pixel differences are counted and reported without failing. Tray and Console notice PNGs are saved without comparison.

## Current limits

- Pixel counts include differences in fonts, gradients, icons, version labels and live graphs. The captures do not cover every focus state or interaction.
- Desktop notices can use GPUI popups, system notifications or both. Tray popups adapt to measured content height. X11 uses SHAPE 1.1 to pass clicks through shadows and gaps. Wayland and X11 servers without input shapes use system notifications. Long text, animation timing and mixed-DPI behavior still need comparison with Electron.
- Linux uses a StatusNotifierItem tray icon. Close to tray minimizes the window. If tray registration fails, the app restores the window and closing it quits.
- Native text composition and multiline selection have GPUI tests. Input methods on live platforms still need validation. Browser restores one folder across launches and keeps other folder positions in memory.
- Published release upgrades, launch at login and cloud-provider consent still need platform validation. Managed alias mounts use the identity observed after creation. If that observation fails or the app attaches to an existing daemon, rclone may report the resolved filesystem as an external mount. The Windows login entry applies to the native executable. macOS uses SMAppService.
- As in Electron, the installer relaunch uses the default launch arguments. With a custom profile or command-line endpoint, use install-on-quit and start the updated app with the original arguments. An installer launch failure triggers reconnection only if rclone was connected. Reconnection cannot resume interrupted transfers automatically.
