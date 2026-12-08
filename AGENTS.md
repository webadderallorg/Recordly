# AGENTS.md

Guidance for agents (and humans) working in this repository.

## What this repo is

Recordly is an open-source desktop screen recorder and demo-video editor built with
Electron, React, Vite and TypeScript. This repository is a personal fork of
[`webadderallorg/Recordly`](https://github.com/webadderallorg/Recordly), published at
[`StarkDroid/Recordly`](https://github.com/StarkDroid/Recordly).

## Remotes and branch policy

| Remote | URL | Role |
| --- | --- | --- |
| `origin` | `https://github.com/webadderallorg/Recordly.git` | Upstream project (read-only for us) |
| `fork` | `https://github.com/StarkDroid/Recordly.git` | Our fork (push target) |

Only two branches should exist, locally and on the fork:

- `main` - clean tracking branch of `origin/main`. Never commit custom work here.
- `feat/local-production` - the working branch containing our customizations,
  integrated PRs and upstream merges. This is the branch that gets pushed.

Everything else (feature branches, PR mirrors, the retired `rewrite/tauri` Tauri
rewrite) is disposable. PR heads are fetched temporarily as `pr/<number>` refs when
integrating a PR, and deleted afterwards.

## What we've done on this fork

- Made the app usable as an account-free local production build: the upstream
  account, billing and cloud-share UI stays in the tree but is disabled by the
  `LOCAL_MODE` flag (`src/lib/localMode.ts`, on by default; set
  `VITE_RECORDLY_LOCAL_MODE=false` to get upstream behavior). Local mode also
  brings list-based screen source picking, detached webcam preview, and local
  caption sidecar export.
- Show the logo reveal on every fresh app launch.
- Integrated helpful open PRs on top of upstream: #1088, #1172, #1354, #1355,
  #1365, #1385, #1387, #1389, #1391, #1392, #1393, #1394 (some were refreshed
  later when the upstream PR got new commits).
- Track upstream `main` regularly and merge it into `feat/local-production`.
  Prefer keeping upstream code and gating our differences behind `LOCAL_MODE`
  over deleting upstream code.
- Retired the Tauri rewrite (`rewrite/tauri`) in favor of the Electron app.

## Local mode

`src/lib/localMode.ts` exports `LOCAL_MODE`. It is enabled in dev/production
builds and disabled under the Vitest runner (so upstream tests keep testing
upstream account flows). Gates live at UI call sites, not inside shared
primitives, so billing components stay testable:

- pricing/auth/account menus, onboarding, shared links and cloud publish are hidden
- caption sidecars and export options are available without an account

When adding a new account/share surface from upstream, wrap its entry point in
`!LOCAL_MODE` instead of deleting it.

## Project shape

```
electron/        Electron main process, IPC handlers, native Windows/macOS helpers
  native/        C++/native capture, cursor, GPU export helpers (built locally, never committed)
src/             React renderer: launch/recording HUD, video editor, billing, i18n
  components/    UI by domain (launch, video-editor, billing, auth, ui)
  lib/           Export pipeline, shortcuts, project persistence helpers
services/        Backend services (share server, browser pages, email, supabase)
scripts/         Build, packaging and distribution tooling
docs/            Project and feature documentation
tests/           Playwright/UI tests
public/, icons/, branding/   Static assets
```

Stack notes: Electron main is emitted as CommonJS (`dist-electron/main.cjs`), the
renderer is React + HeroUI + motion, tests are Vitest (`*.test.ts[x]`), and UI tests
are Playwright.

## Commands

```bash
npm run dev            # Vite dev server for the renderer
npm run typecheck      # tsc --noEmit (must pass after every merge)
npm test               # Vitest suite
npm run lint           # Biome
npm run build:win      # Full Windows build (rebuilds native helpers, then packages)
```

Native helper binaries under `electron/native/bin/` are built locally and are
gitignored. `npm run build:platform-native-helpers` rebuilds them for the current
platform. Upstream still tracks its own copies, so after merging `origin/main`
run `git rm -r --cached electron/native/bin` if a merge reintroduces them.

## Known gotchas

- `electron/ipc/project/manager.test.ts` has one Windows-only failure
  (`ENOTDIR` vs `ENOENT` when scanning an unreadable recordings directory). It is
  an upstream/platform issue, not caused by our changes.
- Upstream keeps changing billing/share code. Our branch keeps that code and
  disables it through `LOCAL_MODE`, so merges of `origin/main` should only
  conflict where we added gates. Prefer upstream code plus `!LOCAL_MODE` over
  deleting anything, then run `npm run typecheck` and the affected tests.
- `LOCAL_MODE` is off under Vitest, so upstream account tests keep passing; do
  not gate shared primitives (`UpgradeButton`, `PlusBadge`) inside themselves.
- Merged PRs may receive new commits upstream. Re-fetch `refs/pull/<n>/head` and
  re-merge instead of assuming the old integration is final.
- `rewrite/tauri` is gone on purpose; do not resurrect it.

## Working agreement

- Keep `main` fast-forwardable to `origin/main`; put all work on
  `feat/local-production`.
- After any upstream or PR merge: run `npm run typecheck` and `npm test`, fix
  integration fallout, and update this file if the shape of the project changes.
- Push finished work to `fork` (`feat/local-production` and `main` only).
