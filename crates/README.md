# LudyRudy native desktop

This workspace builds a separate Rust desktop. Electron remains the shipping app and the visual reference. Follow [#260](https://github.com/Cujuju/LudyRudy/issues/260) for the remaining parity work.

## Run

Use a current Rust toolchain with GPUI 0.3 support. These commands use the toolchain tested on Windows.

```powershell
cargo +1.100 build --workspace --release --locked
cargo +1.100 run --release --locked -p ludyrudy-gpui -- --demo
```

Demo mode creates a temporary profile and routes calls to in-memory fixtures. It needs no Node process, rclone installation, account, or mount driver. Restarting the demo daemon keeps edits until the app exits.

**Use a separate profile when trying real operations.** Without an override the release build uses the same application data directory as Electron. Each frontend has its own instance lock. Avoid running them against the same profile concurrently. The Rust client uses OS credential storage. It cannot import Electron safeStorage records. For an existing encrypted config, enter its current password under Settings → Daemon & Security.

```powershell
$profilePath = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString())
cargo +1.100 run --release --locked -p ludyrudy-gpui -- "--user-data-dir=$profilePath"
```

Managed startup locates rclone or downloads a stable release, verifies its SHA-256 digest, extracts the executable with system tar.exe on Windows or unzip on macOS and Linux, and verifies its version. The rclone update action applies on the next start.

For attachment, add `--rclone-endpoint=<url>` after the Cargo argument separator. Supply Basic credentials in `LUDYRUDY_RCLONE_AUTH` through the process environment. Authenticated non-loopback connections require HTTPS. Detaching leaves the external daemon running.

## Workspace

- [core](core) owns the RC transport, managed process and installation, OAuth, profile and OS credentials, inventory, mounts, file operations, jobs, and fixtures. It has no GPUI dependency.
- [desktop-gpui](desktop-gpui) owns the GPUI views, Tokio bridge, tray, window placement, input handling and accessibility roles. Shared brand and provider SVGs are embedded at build time. Lucide attribution is in [the icon license](desktop-gpui/src/LICENSE-lucide).

## Verification

```powershell
cargo +1.100 fmt --all -- --check
cargo +1.100 check --workspace --locked
cargo +1.100 clippy --workspace --all-targets --locked -- -D warnings
cargo +1.100 test --workspace --locked
```

The opt-in integration checks use temporary directories. Set `RCLONE_CONTRACT_BIN` to the absolute path of rclone v1.76.1. The managed encryption test needs an available OS credential store. The installer test contacts GitHub and downloads a real archive. The cross-implementation test launches the original Node demo server on loopback.

```powershell
cargo +1.100 test -p ludyrudy-core --locked -- --ignored
```

On a Windows desktop with a GPU, this test opens all three notification styles over a hidden main window and checks the native bounds, visibility, and foreground window.

```powershell
cargo +1.100 test -p ludyrudy-gpui --locked windows_popup_does_not_activate -- --ignored
```

## Current limits

- Pixel equality has not been established. Compare the demo at 1280 × 860 against [the reference captures](../docs/images), including typography, focus, icon effects, drawer contents, and light and dark themes.
- Desktop notices use a separate GPUI popup, system delivery, or both. Tray cards use fixed heights. Long text, animation timing, click-through gaps, and mixed-DPI displays still need comparison with Electron. Wayland sessions use system delivery.
- Native text composition has GPUI tests. Multiline pointer positioning and input methods on live platforms still need validation. Folder scroll positions are session-local.
- The Updates pane links to releases. There is no signed GPUI application installer or automatic app update channel. This is separate from updating the managed rclone executable.
- Windows launch-at-login registration applies to the native executable only. The macOS login item is not implemented. macOS and Linux builds and native integrations need platform validation.
