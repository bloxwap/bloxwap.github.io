# CI runners

The `site` and `deploy` jobs in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) run on GitHub-hosted `ubuntu-24.04` runners (free on public repositories, with native GNU `tar` and fast Pages artifact uploads). The `security` job in `ci.yml` and the dedicated security workflows (`security-pr.yml`, `security-nightly.yml`, `security-weekly.yml`) run on the org Apple Silicon Mac minis:

```yaml
runs-on: [self-hosted, macOS, ARM64]
```

Scratch files are written under `$RUNNER_TEMP` (exported as `TMPDIR` via `$GITHUB_ENV`).

## Caching

Do not enable remote `actions/cache` for `bun install` in production release builds (`ci.yml`). Bun's global install cache stores already-extracted package directories, so restoring a mutable remote cache skips re-verifying `bun.lock` SHA-512 tarball hashes. CI installs fresh from npm with `bun install --frozen-lockfile`, `actions/setup-node` sets `package-manager-cache: false`, `oven-sh/setup-bun` sets `no-cache: true`, and `scripts/sync-hig.mjs` verifies both the `bun.lock` integrity hashes and the SHA-256 digests of generated outputs against `docs/hig-release.json`.

## Pages deployment

Pages deploys from GitHub Actions (`ubuntu-24.04`). The `site` job runs `bun install --frozen-lockfile` and `bun run build` to generate package-owned tokens, fonts, and the approved mark, then runs `bun run check` and `bunx playwright install --only-shell chromium` in parallel before executing `bun run test:e2e`. On pushes to `main` and manual `workflow_dispatch` runs on `main`, it stages an explicit allowlist-only publish directory under `$RUNNER_TEMP/site/` containing only `.nojekyll`, `index.html`, `404.html`, `styles.css`, `icon.svg`, `lockup.svg`, `robots.txt`, `sitemap.xml`, `llms.txt`, `og`, `assets`, `developers`, `privacy`, and `docs/hig-release.json` (excluding `docs/ci-runners.md`, `scripts/`, `tests/`, `package.json`, `bun.lock`, `SECURITY.md`, `README.md`, and config files), and uploads it as the Pages artifact. After `site` and the parallel `security` scan succeed, `deploy` publishes that artifact without rebuilding it. Pull requests never deploy.

The repository's Pages source must be set to **GitHub Actions** under **Settings → Pages → Build and deployment → Source**, replacing **Deploy from a branch**. Alternatively, run:

```sh
gh api -X PUT repos/bloxwap/bloxwap.github.io/pages -f build_type=workflow
```

Concurrency cancels superseded runs for the same pull request (`ci-<pr>`), while `deploy` serializes Pages publishes under `github-pages` without cancellation so back-to-back pushes to `main` do not drop deployments.

## Prerequisites on each Mac mini (security workflows)

Security workflows (`security` in `ci.yml`, `security-pr.yml`, `security-nightly.yml`, and `security-weekly.yml`) run on `[self-hosted, macOS, ARM64]` runners via `bloxwap/.github`.

| Tool | Why |
| --- | --- |
| GitHub Actions runner | Registered with the labels `self-hosted`, `macOS`, and `ARM64` |
| Xcode Command Line Tools | Provides `git` for `actions/checkout` |
| `bash` and `/bin/sh` | Workflow `run:` steps |
| Outbound HTTPS | `github.com` and scanner/advisory endpoints |

Self-hosted security jobs guard against fork pull requests (`github.event.pull_request.head.repo.full_name == github.repository`, or `github.event_name != 'pull_request'` in `ci.yml`) so untrusted fork code never runs on the minis.

## Jobs

| Workflow | Job | Runner |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `site` | GitHub-hosted `ubuntu-24.04` |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `deploy` | GitHub-hosted `ubuntu-24.04` |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `security` | self-hosted Mac mini (`[self-hosted, macOS, ARM64]`) |
| [`.github/workflows/security-pr.yml`](../.github/workflows/security-pr.yml) | `gate` | self-hosted Mac mini (`[self-hosted, macOS, ARM64]`) |
| [`.github/workflows/security-nightly.yml`](../.github/workflows/security-nightly.yml) | `scan` | self-hosted Mac mini (`[self-hosted, macOS, ARM64]`) |
| [`.github/workflows/security-weekly.yml`](../.github/workflows/security-weekly.yml) | `semgrep` | self-hosted Mac mini (`[self-hosted, macOS, ARM64]`) |
