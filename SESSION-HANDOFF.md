# Recordly conversation and Windows build handoff

## Where we left off

- Working directory for the Windows build: `E:\Recordly` (`/mnt/e/Recordly` from WSL).
- Git branch: `fix/mp4-export-startup`, commit `96be6fa1` plus uncommitted local build/CSP-fix changes. The CSP fix is not committed yet.
- The original checkout remains at `D:\Bhratesh\Recordly`. Its pre-refork `main` is preserved as `backup/main-before-refork`.
- The local build is labeled **Recordly Local `2.0.0-beta.1.local.2`**. Its separate Windows identity, profile name and shortcuts let it coexist with the official beta. Automatic updates and takeover of the official sign-in protocol are disabled for the local build.
- **Installed on November 29:** executable `E:\Recordly\InstalledApp\Recordly Local.exe`; installer `E:\Recordly\release\Recordly-Local-2.0.0-beta.1.local.2-windows-x64.exe`. Windows should list the local build separately from the original beta.
- **CSP export fix (local.2):** installed app previously failed at `read-source-metadata` with `unsafe-eval` CSP violation from `web-demuxer` blob worker. Fixed by serving `/web-demuxer-worker.js` with a worker-only CSP response header and passing `workerUrl` to WebDemuxer. Renderer document CSP remains strict (no `unsafe-eval`). Production-CSP Playwright regression passes and fails when fix reverted. `smoke:packaged-binaries` passed. Automated CDP clickthrough on a disposable profile copy was blocked by onboarding/profile harness friction; recheck the user's original FHD 30 FPS Save-to-device MP4 in the installed app.

## Conversation summary

1. You asked to clone your Recordly fork and investigate an MP4 export stuck at 0%. The screenshots showed **Publish → Save to device → MP4**, FHD (1920 × 1008), 30 FPS, and the export card saying **“Packaging the final file…”**.
2. The first fork was older than the screenshot's editor. We used upstream `main`, found that the packaging text was a rotating message, and added a deadline and fallback to prevent nonresponsive modern encoder checks from blocking export startup.
3. You deleted and recreated your fork. We fetched the new `origin/main`, matched it to upstream, saved the diverged old local `main` as a backup, and cherry-picked the changes onto `fix/mp4-export-startup`.
4. We reran type checking, 758 unit tests, and two targeted browser checks, including an export that produced a playable MP4. Those results verify the changes on current source; the original recording's exact failure remains unconfirmed.
5. You asked whether the app could be built and installed locally. We agreed to prepare a Windows x64 build in `E:\Recordly`, save the fix notes and this summary, and stop before building the app.

See [EXPORT-FIXES.md](EXPORT-FIXES.md) for the implementation, changed files, and test coverage.

## Windows tools and remaining work

| Tool | Location or status |
| --- | --- |
| Git for Windows | Already present at `C:\Program Files\Git\cmd\git.exe`. |
| Node.js and npm | Verified Node.js `v22.23.5` and npm `10.9.9` in `E:\Recordly\tools\node-v22.23.5-win-x64`. |
| CMake | Verified CMake `4.5.1` in `E:\Recordly\tools\cmake-4.5.1-windows-x86_64\bin`. |
| Python for node-gyp | Verified portable Python `3.12.10` in `E:\Recordly\tools\python-3.12.10-embed-amd64`. The regular installer asked for elevation and was stopped. |
| Visual Studio 2022 Build Tools | Installed at `E:\Recordly\tools\VisualStudioBuildTools` with the MSVC x64/x86 tools and Windows 11 SDK 26100. Offline sources are under `E:\Recordly\tools\vs2022-layout`. |
| MSYS2 UCRT64 | Installed at `E:\Recordly\tools\msys64`; used to build and verify the pinned FFmpeg and FFprobe `8.1.2` binaries. |

The first November 29 build attempt stopped because the bundled `wgc-capture.exe` fingerprint did not match the current source. After space was freed on `C:`, the MSVC and Windows 11 SDK installation succeeded. The capture, GPU export, and cursor helpers rebuilt successfully. Windows packaging then required FFmpeg and FFprobe compiled from Recordly's pinned source. The four source archives passed Recordly's checksum checks and are cached under `.tmp\ffmpeg-source-cache`.

The command that launched the offline download timed out, but the Windows installer and download processes were still running when checked. The layout is not confirmed complete. If those processes have exited and the download is incomplete, the same bootstrapper can resume it from PowerShell:

```powershell
& 'E:\Recordly\tools\installers\vs_BuildTools.exe' --layout 'E:\Recordly\tools\vs2022-layout' --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --lang en-US --wait
```

References: [Visual Studio installation locations](https://learn.microsoft.com/en-us/visualstudio/install/change-installation-locations) and [offline installation](https://learn.microsoft.com/en-us/visualstudio/install/create-an-offline-installation-of-visual-studio).

## Resume when ready to build

Use **Windows PowerShell**. Reuse existing staged assets where possible (`node_modules`, FFmpeg/FFprobe in `node_modules`, rebuilt native helpers in `electron/native/bin`, caches under `tools/`) — avoid `npm ci`/full native rebuilds unless needed.

```powershell
Set-Location E:\Recordly
$tools = 'E:\Recordly\tools'
$env:Path = "$tools\node-v22.23.5-win-x64;$tools\cmake-4.5.1-windows-x86_64\bin;$tools\python-3.12.10-embed-amd64;$env:Path"
$env:NODE_GYP_FORCE_PYTHON = "$tools\python-3.12.10-embed-amd64\python.exe"
$env:npm_config_cache = "$tools\npm-cache"
$env:ELECTRON_CACHE = "$tools\electron-cache"
$env:ELECTRON_BUILDER_CACHE = "$tools\electron-builder-cache"
$env:RECORDLY_MSYS2_ROOT = "$tools\msys64"
$env:TEMP = "$tools\temp"
$env:TMP = $env:TEMP

# If only renderer/electron code changed:
npm.cmd run typecheck
npx.cmd vite build --config vite.config.ts
npx.cmd tsc
npm.cmd run normalize:electron-main-cjs
npm.cmd run smoke:electron-main-cjs
npx.cmd electron-builder --win nsis --x64 --publish never
npm.cmd run smoke:packaged-binaries
taskkill /IM "Recordly Local.exe" /F
.\release\Recordly-Local-2.0.0-beta.1.local.2-windows-x64.exe /S /D=E:\Recordly\InstalledApp
```

**Status:** `local.2` installer built and installed at `E:\Recordly\InstalledApp\Recordly Local.exe`. The production-CSP Playwright regression for the reported `unsafe-eval` demuxer failure passes; `smoke:packaged-binaries` passes. **Still outstanding:** manual confirmation in the installed app for the original project **Save to device → MP4 → FHD (1920×1008) → 30 FPS**, and confirmation the official beta remains installed/unaffected.
