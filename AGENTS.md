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

- Made the app usable as an account-free local production build: no billing UI in
  the launch/export surfaces, list-based screen source picking, detached webcam
  preview, and local caption sidecar export.
- Show the logo reveal on every fresh app launch.
- Integrated helpful open PRs on top of upstream: #1088, #1172, #1354, #1355,
  #1365, #1385, #1387, #1389, #1391, #1392, #1393, #1394 (some were refreshed
  later when the upstream PR got new commits).
- Track upstream `main` regularly and merge it into `feat/local-production`,
  resolving conflicts in favor of upstream for shared code and in favor of our
  account-free versions for billing/share UI.
- Retired the Tauri rewrite (`rewrite/tauri`) in favor of the Electron app.

## Project shape

```
electron/        Electron main process, IPC handlers, native Windows/macOS helpers
  native/        C++/native capture, cursor, GPU export helpers (prebuilt binaries committed)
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

Native helper binaries under `electron/native/bin/` are tracked. Rebuilding them
changes checked-in binaries; only commit those when the rebuild is intentional.

## Known gotchas

- `electron/ipc/project/manager.test.ts` has one Windows-only failure
  (`ENOTDIR` vs `ENOENT` when scanning an unreadable recordings directory). It is
  an upstream/platform issue, not caused by our changes.
- Upstream keeps changing billing/share code. Our branch deliberately removes
  those surfaces from the launch and export UI, so merges of `origin/main`
  frequently conflict in `ExportSettingsMenu.tsx`, `EditorExportMenu.tsx` and
  billing tests. Resolve by keeping our account-free UI and taking upstream for
  everything else, then run `npm run typecheck` and the affected tests.
- Merged PRs may receive new commits upstream. Re-fetch `refs/pull/<n>/head` and
  re-merge instead of assuming the old integration is final.
- `rewrite/tauri` is gone on purpose; do not resurrect it.

## Working agreement

- Keep `main` fast-forwardable to `origin/main`; put all work on
  `feat/local-production`.
- After any upstream or PR merge: run `npm run typecheck` and `npm test`, fix
  integration fallout, and update this file if the shape of the project changes.
- Push finished work to `fork` (`feat/local-production` and `main` only).
