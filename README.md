<h1 align="center">Bloxwap Open Source</h1>

<p align="center"><strong>SDKs, design tools, typefaces, and apps built in the open. <a href="https://bloxwap.github.io/">Visit the website</a>.</strong></p>

<p align="center">
  <a href="https://github.com/bloxwap/bloxwap.github.io/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/bloxwap/bloxwap.github.io/ci.yml?branch=main&amp;label=CI&amp;style=flat-square"></a>
</p>

## Features

- **Project directory.** Links to every Bloxwap open-source repository, documentation site, and live demo where available.
- **Developer portal.** Quickstarts, API references, guides, sandboxes, and machine-readable summaries.
- **Consistent design.** Bloxwap HIG tokens and fonts, responsive layouts, keyboard focus, and social cards.
- **Tested deployment.** Static-site checks and Chromium tests run before GitHub Actions publishes the tested `main` artifact.

## Projects

- [bloxwap/chart](https://github.com/bloxwap/chart) — Chart SDK, [docs](https://bloxwap.github.io/chart/)
- [bloxwap/hyperliquid](https://github.com/bloxwap/hyperliquid) — Hyperliquid SDK, [docs](https://bloxwap.github.io/hyperliquid/)
- [bloxwap/smart-rpc](https://github.com/bloxwap/smart-rpc) — Adaptive multi-chain JSON-RPC router across 22 chains (EVM, Solana, and Tron), [docs](https://bloxwap.github.io/smart-rpc/)
- [bloxwap/agent-cli](https://github.com/bloxwap/agent-cli) — Hyperliquid trading tools for agents, [docs](https://bloxwap.github.io/agent-cli/)
- [bloxwap/hig](https://github.com/bloxwap/hig) — Bloxwap Human Interface Guidelines and design system, [docs](https://bloxwap.github.io/hig/)
- [bloxwap/icons](https://github.com/bloxwap/icons) — Curated UI icons and brand/token/exchange assets, [gallery and docs](https://bloxwap.github.io/icons/)
- [bloxwap/font](https://github.com/bloxwap/font) — Sans, Mono, and Pixel typefaces, [type tester and docs](https://bloxwap.github.io/font/)
- [bloxwap/sfx](https://github.com/bloxwap/sfx) — Interface sound effects for Web and React Native (23 synthesized sounds), [sound board and docs](https://bloxwap.github.io/sfx/)
- [bloxwap/haptic](https://github.com/bloxwap/haptic) — Haptic feedback for React and React Native, [docs](https://bloxwap.github.io/haptic/)
- [bloxwap/screensaver](https://github.com/bloxwap/screensaver) — Bitcoin, Solana, Ethereum, and Hyperliquid screensavers for Mac, Windows, and Linux, [downloads, live browser previews, and docs](https://bloxwap.github.io/screensaver/)

## Local setup

Requires Node.js 24 or newer and Bun.

```sh
bun install --frozen-lockfile
bun run dev  # build generated assets and serve http://localhost:3900
```

## Documentation

Browse the [developer portal](https://bloxwap.github.io/developers/) for project guides and API references, or read the machine-readable [project summaries](https://bloxwap.github.io/llms.txt). This repository's [CI runner guide](docs/ci-runners.md) covers local tooling, self-hosted runners, and GitHub Pages setup.

## Development

This repository uses Bun (`bun.lock`) with Node.js 24 or newer. Run these commands from the repository root:

```sh
bun run build               # generate CSS, fonts, approved mark, and asset hashes
bun run check               # literal/role, page, brand, and OG checks plus unit tests; verifies generated assets
bun run check:npm-versions  # compare gallery metadata with live npm releases
bun run test                # run unit tests in scripts/*.test.mjs
bun run test:e2e            # fonts, roles, keyboard focus, responsive reflow, SDK links, and OG card
bun run og                  # render og/home.png from scripts/og-card.html
```

Install Playwright's Chromium binary once before running `bun run test:e2e`:

```sh
bunx playwright install chromium
```

CI (`site` and `deploy` in [`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on GitHub-hosted `ubuntu-24.04` runners, while the release `security` scan runs in parallel on self-hosted Apple Silicon Mac minis (`runs-on: [self-hosted, macOS, ARM64]`). The `deploy` job is gated on both `site` and `security` (`needs: [site, security]`) before publishing the allowlist-staged Pages artifact on pushes to `main` and manual runs on `main`. The repository Pages source must be **GitHub Actions** in **Settings → Pages**, as described in the [runner guide](docs/ci-runners.md).

## Design system

The pages follow the [Bloxwap HIG](https://github.com/bloxwap/hig) plain-CSS path (bloxwap/hig#61):

- `styles.css` uses only `--hig-*` roles (color, type, space, radius, motion, and density). It defines no values of its own; `bun run check` fails on literal colors (hex, color functions, and named colors anywhere in a value, shorthands included, outside `var(--hig-*)`), type, spacing, radius, durations, or `px` heights. `scripts/check.test.mjs` (run as part of `bun run test` and `bun run check`) plants literals to prove each rule fails.
- The nav and footer lockups are sized in `rem`, so they scale with root text; `bun run test:e2e` checks they double at 200% text.
- `assets/hig/tokens.css` is `@bloxwap/hig/tokens/css`, and `icon.svg` is the approved mark `@bloxwap/hig/tokens/mark.svg`, both generated from the exact npm `@bloxwap/hig@0.17.0` release. [`docs/hig-release.json`](docs/hig-release.json) and `bun.lock` pin its registry URL, integrity hash, and generated output SHA-256 digests, and CI installs that same release fresh from npm without remote `actions/cache`. The page follows the HIG's no-resting-strokes rule: cards, pills, and panels are set apart by fill, not borders.
- `assets/font/` holds the core Bloxwap Sans and Mono faces from `@bloxwap/font@0.4.0` (pinned in `bun.lock` and `docs/hig-release.json`) and their `@font-face` rules.
- `lockup.svg` is the supplied Bloxwap lockup, verbatim from [bloxwap/font](https://github.com/bloxwap/font) `apps/docs/public/logos/bloxwap-lockup.svg`; `bun run check` verifies its hash.
- `og/home.png` is rendered from `scripts/og-card.html` with `bun run og`.

Never edit `assets/hig/`, `assets/font/`, `assets/provenance.json`, or `icon.svg` by hand. `bun run build` generates these ignored outputs from the locked packages. CI checks their bytes, tests the resulting site, and uploads an allowlist-only staging directory for Pages deployment. The generated assets and vendored candidate tarballs are no longer committed; all three copied-asset drift exceptions are retired (#25). HIG is one package; the unpublished `@bloxwap/hig-*` 0.1 packages 404 on npm. The token CSS and mark match the `v0.17.0` source commit in `docs/hig-release.json`.

## Upgrading HIG

1. Update the exact `@bloxwap/hig` version in `package.json` and refresh `bun.lock` with `bun install` without changing other dependencies. CI installs from `bun.lock`, and `scripts/sync-hig.mjs` checks `bun.lock`.
2. Update `docs/hig-release.json` with the reviewed source commit, registry URL, lockfile integrity, and expected output SHA-256 digests. If the npm release has no GitHub tag, pin the commit whose `@bloxwap/hig/tokens/css` and mark match the tarball.
3. Run `bun run build`, `bun run check`, and `bun run test:e2e`, and update the `bloxwap.github.io` row in [bloxwap/hig](https://github.com/bloxwap/hig) `planning/adoption.json`.

The earlier registry migration onto `@bloxwap/hig-tokens@0.1.0` is recorded in [`docs/hig-registry-verification.json`](docs/hig-registry-verification.json). Fonts and the approved mark kept the same bytes through that migration; homepage and developer-page screenshots at 1440px and 390px were byte-identical.

Rollback: revert the adopting PR.

## License

Licensing is project-specific; see each linked project repository. This repository does not currently include a top-level license file.
