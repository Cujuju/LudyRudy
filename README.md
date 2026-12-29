# LudyRudy

Desktop app for [rclone](https://rclone.org) on Windows, macOS and Linux. Mount cloud storage as a drive, keep files in encrypted vaults, browse remotes, and run copy and sync jobs without the command line.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/dashboard-light.png">
  <img alt="Dashboard with demo data: mounts linked to their remotes, live transfer speed, remotes list" src="docs/images/dashboard-dark.png">
</picture>

## Install

Download `LudyRudy-Setup-<version>.exe` from [Releases](https://github.com/Cujuju/ludyRudy/releases). On macOS and Linux, [build from source](#development) with `pnpm package`.

LudyRudy doesn't bundle rclone. On first launch it downloads the latest rclone release, verifies it, and keeps it in your user profile. **Settings → Daemon & Security** updates it.

Mounting needs a FUSE driver:

| System | Install |
|---|---|
| Windows | [WinFsp](https://winfsp.dev) |
| macOS | [FUSE-T](https://www.fuse-t.org) (no kernel extension) or macFUSE |
| Linux | FUSE 3 (`fusermount3`) |

## Quick start

1. **Storage → Add remote**: pick a provider and sign in.
2. **Storage → Create vault** to add an encrypted folder on top of a remote.
3. **Storage → Add mount**, or **New mount** on the Dashboard, to open a remote or vault as a drive.
4. **Transfers → New job** to set up a copy or sync. Jobs dry-run first by default.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/storage-light.png">
  <img alt="Storage page: remotes with their mounts and encrypted vaults" src="docs/images/storage-dark.png">
</picture>

## Pages

| Page | What it does |
|---|---|
| **Dashboard** | Each mount and the remote behind it, transfer speed, active transfers, recent job runs. |
| **Storage** | Add, edit, test and check quota on remotes. Create vaults, add mounts, mount and unmount. |
| **Browser** | Browse any remote. Upload, download, rename, delete and create folders. |
| **Transfers** | Live transfers, bandwidth limit, completed transfers, and saved copy and sync jobs. |
| **Logs** | rclone's output. |
| **Settings** | Theme, sidebar icons, tray and startup, notifications, and the rclone daemon. |

Pick from ten light and dark themes, or follow the system, under **Settings → Appearance**.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/appearance-light.png">
  <img alt="Appearance settings: theme choices and sidebar icon styles" src="docs/images/appearance-dark.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/browser-light.png">
  <img alt="Browser page: folders and files on a Google Drive remote with file details" src="docs/images/browser-dark.png">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/transfers-light.png">
  <img alt="Transfers page: active transfer, bandwidth limit, copy and sync jobs" src="docs/images/transfers-dark.png">
</picture>

## Using your own rclone daemon

LudyRudy runs its own rclone daemon by default. To use one that's already running, set **Settings → Daemon & Security → External endpoint override**, or start the app with `--rclone-endpoint=<url>`. If the daemon needs a login, set `LUDYRUDY_RCLONE_AUTH=user:password` before starting the app. Logins to another computer need HTTPS.

## Development

LudyRudy's primary desktop app is built with **Rust + GPUI** (`crates/core` and `crates/desktop-gpui`). Install the pinned Rust toolchain (`1.100.1`), plus Node.js 26 LTS and pnpm from [package.json](package.json) for packaging and scripts. Check out [`solidjs-toolkit`](https://github.com/Cujuju/solidjs-toolkit) next to this repository when running packaging or legacy Electron checks.

```sh
rustup toolchain install 1.100.1 --profile minimal --component rustfmt,clippy
pnpm dev                          # run the GPUI desktop in debug mode
pnpm demo                         # open the GPUI desktop on isolated in-memory fixtures
pnpm smoke                        # render all six GPUI pages on a throwaway profile and quit
pnpm package                      # build native platform installers in dist/
```

See [crates/README.md](crates/README.md) for Cargo verification commands, capture comparisons, and opt-in integration tests.

### Deprecated Electron app

The original Electron + SolidJS app (`src/`) is **deprecated** and remains in the repository as a reference implementation (and for `pnpm screenshots` / `site/`). Its scripts remain available under the `:electron` suffix (`pnpm dev:electron`, `pnpm demo:electron`, `pnpm smoke:electron`, `pnpm package:electron`).

`pnpm screenshots` captures the Dashboard, Storage, Browser, Transfers and Appearance settings from the demo in a dark and a light theme into `docs/images/`. `pnpm release promote` reruns it and merges a PR with any changed images, so they match each stable release. Run either on Windows so drive letters and window controls match the images, with port 5572 free.

## Website

`site/` holds the product site. It reads themes, provider names, icons and screenshots from the app, so those stay in step.

```sh
pnpm site:dev     # run with hot reload
pnpm site:build   # static files in dist/site, for any host
```

To add a feature, append an entry to `site/src/exhibits/rooms.ts` (a large work) or `site/src/exhibits/studies.ts` (a small one) and give it a component from `site/src/art/`. The layout and directory pick it up.

## License

[MIT](LICENSE)
