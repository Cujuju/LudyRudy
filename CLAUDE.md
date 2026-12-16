# ludyRudy

Electron + SolidJS desktop manager for rclone. The renderer accesses the main process through the typed preload API. Keep daemon requests and secrets in the main process.

Use a sibling `solidjs-toolkit` checkout for linked packages. Checks and release builds use the toolkit's `main`. The [application checks workflow](.github/workflows/app-checks.yml) pins the CI toolchain. Run `pnpm install --frozen-lockfile` in both checkouts. Typecheck, tests, and the app build resolve the toolkit source via `cujuju-source`, so the toolkit checkout needs no build step.

Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `env -u ELECTRON_RUN_AS_NODE pnpm smoke` before handoff. Smoke uses a disposable profile and a fake rclone daemon. Use `pnpm rclone:fetch` only for the pinned RC contract suite (`RCLONE_CONTRACT_REQUIRED=1 pnpm test:contract`).

Packages exclude rclone. On macOS, Linux, and Windows, the first managed launch downloads and verifies rclone. Subsequent launches reuse the installed copy. Settings → Daemon & Security updates the per-user copy for the next daemon start. Extraction uses system tar.exe on Windows and unzip on macOS/Linux.

For local development with a running rclone daemon, pass `--rclone-endpoint=<url>` after `pnpm dev --`. Set `LUDYRUDY_RCLONE_AUTH` for authenticated attachment using the Basic authentication credential format. Authenticated non-loopback endpoints require HTTPS. Use `pnpm demo` for the isolated fixtures.

Track work in [Cujuju/ludyRudy Issues](https://github.com/Cujuju/ludyRudy/issues).

## Project review workflow

1. Record the app and toolkit commit IDs, target platform, runtime versions, and pinned rclone version. Install from the lockfiles in isolated checkouts. Run the handoff checks above and record any pre-existing failures.
2. Trace each user action through the renderer, preload, IPC, service, and RC method. Cover managed and attached daemons, config changes, restarts, cancellation, partial completion, retries, stale responses, and platform path rules. Review settings and credential handling in main.
3. Check the actual RC response against the pinned rclone binary when a finding depends on its behavior. Use a disposable profile, config, and temporary local folders. Keep the fake-daemon smoke suite for renderer and IPC coverage.
4. Check keyboard focus, theme contrast, and feedback during busy or failed actions. Measure repeat work on large listings and during idle polling. For duplicated code, identify the shared behavior and test what existing callers rely on before proposing extraction.
5. Review development, packaging, release automation, and tests for setup assumptions and platform gaps. Compare fake responses with the real daemon for the contracts under review.
6. Verify each finding with a focused check or a complete source trace. Search existing issues and open pull requests. File one issue per independently actionable root cause with the impact, conditions, evidence, links pinned to the reviewed commit, and a regression check. Link the issues to the review and record what was untested.
