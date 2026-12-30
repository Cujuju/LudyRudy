# ludyRudy

Rust + GPUI desktop manager for rclone (`crates/core` and `crates/desktop-gpui`). Keep daemon requests and secrets in `ludyrudy-core`. The legacy Electron + SolidJS app (`src/`) is **deprecated** and kept in-tree as a reference and for packaging/website tooling until retired.

Before handoff, run `node ~/.claude/skills/cujuju/portfolio/verify.mjs` from the repository root. It runs lint, typecheck, Rust checks, tests and app smoke runs only where the diff against `origin/main` can affect them, and everything when it cannot tell. Add `--explain` to preview or `--full` for the whole suite. The selection rules are in [scripts/verifyPlan.mts](scripts/verifyPlan.mts). CI runs the full suite on every pull request.

Without that tool, run `cargo +1.100.1 fmt --all -- --check`, `cargo +1.100.1 clippy --workspace --all-targets --locked -- -D warnings`, `cargo +1.100.1 test --workspace --locked` and `pnpm smoke` for Rust changes, and `pnpm lint`, `pnpm typecheck`, `pnpm test` and `env -u ELECTRON_RUN_AS_NODE pnpm smoke:electron` for the rest.

For the primary GPUI app, use the pinned Rust toolchain (`1.100.1`). See [crates/README.md](crates/README.md) for opt-in integration and capture checks.

When touching the deprecated Electron app, packaging scripts, or `site/`, use a sibling `solidjs-toolkit` checkout for linked packages (checks and release builds use the toolkit's `main`; [application checks workflow](.github/workflows/app-checks.yml) pins the CI toolchain). Run `pnpm install --frozen-lockfile` in both checkouts. Use `pnpm rclone:fetch` only for the pinned RC contract suite (`RCLONE_CONTRACT_REQUIRED=1 pnpm test:contract`).

Packages exclude rclone. On macOS, Linux, and Windows, the first managed launch downloads and verifies rclone. Subsequent launches reuse the installed copy. Settings → Daemon & Security updates the per-user copy for the next daemon start. Extraction uses system tar.exe on Windows and unzip on macOS/Linux.

For local development with a running rclone daemon, pass `--rclone-endpoint=<url>` after `pnpm dev --` (or `pnpm dev:electron --` for the deprecated Electron app). Set `LUDYRUDY_RCLONE_AUTH` for authenticated attachment using the Basic authentication credential format. Authenticated non-loopback endpoints require HTTPS. Use `pnpm demo` for isolated GPUI fixtures (`pnpm demo:electron` for Electron).

Track work in [Cujuju/ludyRudy Issues](https://github.com/Cujuju/ludyRudy/issues).

## Project review workflow

1. Record the app and toolkit commit IDs, target platform, runtime versions, and pinned rclone version. Install from the lockfiles in isolated checkouts. Run the handoff checks above with `--full` and record any pre-existing failures.
2. Trace each user action through the renderer, preload, IPC, service, and RC method. Cover managed and attached daemons, config changes, restarts, cancellation, partial completion, retries, stale responses, and platform path rules. Review settings and credential handling in main.
3. Check the actual RC response against the pinned rclone binary when a finding depends on its behavior. Use a disposable profile, config, and temporary local folders. Keep the fake-daemon smoke suite for renderer and IPC coverage.
4. Check keyboard focus, theme contrast, and feedback during busy or failed actions. Measure repeat work on large listings and during idle polling. For duplicated code, identify the shared behavior and test what existing callers rely on before proposing extraction.
5. Review development, packaging, release automation, and tests for setup assumptions and platform gaps. Compare fake responses with the real daemon for the contracts under review.
6. Verify each finding with a focused check or a complete source trace. Search existing issues and open pull requests. File one issue per independently actionable root cause with the impact, conditions, evidence, links pinned to the reviewed commit, and a regression check. Link the issues to the review and record what was untested.
