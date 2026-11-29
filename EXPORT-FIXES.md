# Recordly MP4 export fixes

## Reported behavior

1. **Startup stall (fixed earlier on this branch).** The editor's **Publish → Save to device → MP4** export showed **“Packaging the final file…”** with the progress bar at **0%**. The selected preset in the screenshot was **FHD (1920 × 1008), 30 FPS**. The original project and Windows export diagnostics were not available for testing.
2. **Installed-app CSP failure (fixed in `local.2`).** The installed Windows app reached `read-source-metadata`, retried the video reader, and failed before any output frames with: `Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script: script-src 'self' 'wasm-unsafe-eval' ...`. Export diagnostics showed native encoder selected in ~24 ms, first reader failure ~255 ms into metadata, total failure ~0.54 s, zero frames.

## Changes

1. **Bound MP4 encoder support checks.** A WebCodecs `VideoEncoder.isConfigSupported()` call can leave an export waiting before its first frame. The checks in MP4 dimension selection and the modern MP4 backends now have an **8-second deadline per probe**. When a hardware check stalls, the modern WebCodecs path can try software encoding, and the modern native-stream path can use its existing FFmpeg raw-frame fallback. An inconclusive probe failure is reported rather than treated as proof that a smaller resolution is needed.
2. **Show the actual startup phase.** The export card displays **“Preparing export…”** while preparing. Removed **“Packaging the final file…”** from the rotating loading messages, which could appear before rendering had begun. The existing finishing and saving labels remain in use for those phases.
3. **Serve the web-demuxer worker with a worker-only CSP.** `web-demuxer` 4.0.0 boots its Emscripten worker from an inline blob by default. Blob workers inherit the renderer CSP, and the worker’s Emscripten glue compiles ccall invokers with `new Function`, which the packaged renderer correctly blocks. The fix keeps the renderer CSP strict and serves the same worker source as `/web-demuxer-worker.js` with a response-only CSP that allows `'unsafe-eval'` for that worker script. `scripts/sync-web-demuxer-worker.mjs` extracts the worker from the installed package and patches `web-demuxer` to accept a `workerUrl`; all exporter demuxer call sites pass the same-origin worker URL. The packaged renderer server attaches the worker CSP; the Vite build still emits the strict document CSP.

## Git references

- Fork: <https://github.com/bhrateshd/Recordly>
- Upstream: <https://github.com/webadderallorg/Recordly>
- Verified base: `c89b7987babad5a298f19177c7df3f3b742b9aa5`
- Original local fix: `79764e0b` on `fix/export-packaging-hang`
- Cherry-picked fix: `96be6fa1` on `fix/mp4-export-startup`

The original checkout is `D:\Bhratesh\Recordly`. Its old `main` is preserved as `backup/main-before-refork`.

## Changed files

| Area | Files |
| --- | --- |
| Encoder probes and fallback | `src/lib/exporter/mp4Support.ts`, `src/lib/exporter/modernNativeStreamStart.ts`, `src/lib/exporter/modernWebCodecsBackend.ts` |
| Export status | `src/components/video-editor/export/useExportStatusViewModel.ts`, `src/components/video-editor/export/exportLoadingMessages.ts` |
| Web-demuxer CSP fix | `scripts/sync-web-demuxer-worker.mjs`, `public/web-demuxer-worker.js`, `src/lib/exporter/webDemuxerWorker.ts`, `src/lib/exporter/videoDemuxerMetadata.ts`, `src/lib/exporter/audioMediaProcessor.ts`, `src/lib/exporter/audioProcessorBase.ts`, `electron/rendererServer.ts`, `biome.json` |
| Regression tests | `src/lib/exporter/mp4Support.test.ts`, `src/lib/exporter/annexBEncoderFallback.test.ts`, `tests/ui/export-progress.spec.ts`, `src/lib/exporter/webDemuxerWorker.test.ts`, `electron/rendererServer.test.ts`, `tests/ui/modern-video-export.spec.ts` (production-CSP export) |

## Verification

- TypeScript type checking passed.
- Vitest: **4845 passed, 23 failed, 82 skipped** across the full suite. The 23 failures are pre-existing/environment-sensitive on this Windows machine (symlink-permission EPERM in file-security tests; unrelated auth-storage/distribution/store-package assertions). Targeted tests for the fix passed: `webDemuxerWorker.test.ts`, `electron/rendererServer.test.ts`, `audioMediaProcessor.test.ts`.
- Playwright: **"exports a playable MP4 under the packaged renderer policy" passed**. The same test failed when the demuxer call was temporarily reverted to the blob worker (EvalError / no metadata), confirming it catches the reported CSP failure.
- Windows build: `tsc`, `vite build`, electron main normalize/smoke passed. `dist/web-demuxer-worker.js` is emitted and the built `dist/index.html` CSP contains no `unsafe-eval`.
- Packaging: `electron-builder --win nsis --x64 --publish never` produced `release/Recordly-Local-2.0.0-beta.1.local.2-windows-x64.exe`; `npm run smoke:packaged-binaries` passed.
- Installed `local.2` to `E:\Recordly\InstalledApp\Recordly Local.exe`. Automated CDP export against a disposable profile copy hit onboarding/profile-harness friction and did not complete a full in-app export clickthrough; the production-CSP Playwright regression is the direct automated coverage for the exact failure mode. The user's original project/export path should be rechecked in the installed app.
