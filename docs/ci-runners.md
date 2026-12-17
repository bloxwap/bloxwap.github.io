# CI runners

The first-party `site` and `deploy` jobs in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) run on the org Apple Silicon Mac minis:

```yaml
runs-on: [self-hosted, macOS, ARM64]
```

Jobs stay queued until a runner with all three labels is online. Workflows do not call `apt`, `sudo`, or `playwright install --with-deps` (that flag installs Linux packages). Shell used by CI is POSIX / BSD-portable and writes scratch files under `$RUNNER_TEMP` (exported as `TMPDIR` via `$GITHUB_ENV`).

## Caching

Use Bun's local on-disk package cache; do not enable remote Actions caches. CI installs from `bun.lock` with `bun install --frozen-lockfile`. `scripts/sync-hig.mjs` reads `bun.lock` to verify the reviewed registry releases.

## Pages deployment

Pages now deploys from Actions on the minis. The `site` job runs `bun install --frozen-lockfile` and `bun run build` to generate package-owned tokens, fonts and the approved mark, then runs `bun run check` (including native anti-drift checks in `scripts/check.mjs`, with no cross-repo `bloxwap/hig` clone) and `bun run test:e2e` concurrently on the single checkout. On pushes to `main` and manual `workflow_dispatch` runs on `main`, it stages an allowlist-only publish directory under `$RUNNER_TEMP/site/` containing only `.nojekyll`, `index.html`, `404.html`, `styles.css`, `icon.svg`, `lockup.svg`, `robots.txt`, `sitemap.xml`, `llms.txt`, `og`, `assets`, `developers`, `privacy`, and `docs` (excluding internal `scripts/`, `tests/`, `package.json`, `bun.lock`, and config files), and uploads it as the Pages artifact. After `site` and the parallel `security` scan succeed, `deploy` publishes that artifact without rebuilding it. Pull requests never deploy.

The repository's Pages source must be set to **GitHub Actions** under **Settings → Pages → Build and deployment → Source**, replacing **Deploy from a branch**. Alternatively, run:

```sh
gh api -X PUT repos/bloxwap/bloxwap.github.io/pages -f build_type=workflow
```

Concurrency is scoped per job: `site` cancels superseded runs only for the same pull request (`ci-site-...`), while `deploy` serializes Pages publishes under `github-pages` without cancellation so back-to-back pushes to `main` do not stall `site` or `security`.

## Prerequisites on each Mac mini

Install these on the machine (or confirm they are already present). Do not rely on the workflow to `brew install` or elevate privileges.

| Tool | Why |
| --- | --- |
| GitHub Actions runner | Registered with the default labels `self-hosted`, `macOS`, and `ARM64` |
| Xcode Command Line Tools | Provides `git` for `actions/checkout` |
| `bash` and `/bin/sh` | Workflow `run:` steps (macOS ships both; bash 3.2 is enough) |
| `rsync`, GNU `tar` (`gtar`) | Stages the allowlist-only publish directory and packages the Pages artifact on macOS |
| `curl`, `tar`, `sed`, `shasum` | Stock macOS. Not invoked by this workflow today; keep them for BSD-portable scripts |
| Outbound HTTPS | `github.com` (this repo), the npm registry, and Playwright's browser CDN |

Node.js 24 is **not** a machine prerequisite. `actions/setup-node` (`package-manager-cache: false`) downloads the `darwin-arm64` distribution into the runner tool cache.

Bun 1.4.2 is installed by the SHA-pinned `oven-sh/setup-bun` action.

### Playwright

`bun run test:e2e` launches Chromium. Before invoking the Playwright CLI, the workflow checks whether `chromium.executablePath()` already exists on disk and only runs:

```sh
bunx playwright install chromium
```

when the browser binary is missing. Browsers reuse Playwright's default `~/Library/Caches/ms-playwright` directory, which persists between jobs on the minis, so warm runners skip the install check. There is no `--with-deps` and no `apt`/`sudo`.

### Not required

- Docker or container actions
- GNU `sed` / GNU `grep` / `jq`
- PulseAudio, `xvfb`, or other Linux desktop packages
- Preinstalled `node_modules` (the `site` job runs `bun install --frozen-lockfile`; Bun's local package cache is enough — do not restore GitHub's remote `actions/cache`)

## Operator notes

- Give the runner enough free disk for `bun install --frozen-lockfile` and a Chromium download (no cross-repo `.hig` checkout is performed).
- Headless Chromium on macOS does not need the Accessibility TCC prompt that headed browsers do.
- Self-hosted jobs guard against fork pull requests (`github.event.pull_request.head.repo.full_name == github.repository`) so untrusted fork code never runs on the minis.

## Jobs

| Workflow | Job | Runner |
| --- | --- | --- |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `security` | self-hosted Mac mini |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `site` | self-hosted Mac mini |
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `deploy` | self-hosted Mac mini |
