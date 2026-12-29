# Preview proxies

Related issue: [#1432](https://github.com/webadderallorg/Recordly/issues/1432), proxy preview only.

Development and packaged builds automatically prepare previews for every supported local screen recording, imported video and enabled webcam after two seconds of paused, settled editing. Even short clips and small videos benefit from frequent keyframes when scrubbing. The default profile fits the source within 2560 × 1440 (2K) without upscaling. Three consecutive completed paused seeks taking at least 75 ms on the active screen proxy request the next smaller size at a settled pause. The current preview stays active during preparation. A new screen recording starts at the default ceiling again. Playback also scales its drawing buffer under sustained rendering pressure and restores it as performance recovers. Preparing a preview costs encoding time and local storage, and a second encode can soften detail. The editor keeps the original when conversion is unsupported or fails.

Packaged builds use automatic preparation without a manual picker. Previews are local recording copies. Only the creating editor document can reuse them. Recordly stores previews in a private, per-session folder beside the app profile, outside the folders older builds can read by default. The active cache can retain up to 12 files and 2 GiB on disk.

### Recover files from older builds

At startup Recordly moves files matching legacy preview names in its session and idle slots to the system Trash or Recycle Bin. If the move fails, the file remains in place. Before downgrading, close all instances and check for leftover files in the `preview-proxies` directories under the primary profile, its session folder and each `instance-sessions/slot-N` folder, even if no warning appeared.

Recordly reserves those directories for cache management. Saving exports there is blocked, and a project or checkpoint that uses a recording there can fail to reopen, even if cleanup left the file in place.

1. Quit Recordly and check both the original folder and the system Trash or Recycle Bin for missing media.
2. **Move any recovered exports or original recordings outside all preview folders before restarting Recordly.** Restoring a matching filename to its old location can send it back to the Trash at the next startup.
3. Reopen Recordly and relink or reimport the media from its new location. Choose a normal media folder for future exports.

## Preparation and development controls

Preparation runs one source at a time. Playback can continue on the original until the next settled pause. Export cancels automatic preparation. Manual changes and cancellation take priority for the current screen source.

In a development build, open **Proxy** beside **Crop**. Choose **1440p** (default), **1080p**, **720p** or **540p Fast**, and select the main video, the webcam, or both. The source rows show a representative midpoint thumbnail when available and the original dimensions. Hover a thumbnail to loop through its filmstrip; if it isn't cached, Recordly samples a few frames across the source without disturbing playback. The thumbnail stays still with reduced motion. Recordly joins imported clips into the main video; timeline cuts aren't separate source files.

**Prepare preview proxies** encodes only the selected sources, one at a time. If playback is paused, each prepared source can switch immediately at the current playhead, without waiting for the other. The **Use preview proxies** switch only changes which video is displayed. Use the source’s actions menu to regenerate an existing proxy. Neither the cache paths nor the active toggle are written into the project.

- The Mediabunny worker uses a range-capable local source and streams positional MP4 writes with backpressure. Portrait media uses the same bounds rotated. All profiles preserve source frame timing and use frequent keyframes. The cache keeps each profile separate. The temporary file is discarded on cancellation or conversion failure.
- HDR sources are tone-mapped to BT.709 for the preview only in a separate FFmpeg process. On Linux a compatible VA-API device can decode, scale, tone-map and encode supported AV1/PQ footage, with a CPU fallback when unavailable. Global Electron GPU settings are untouched. Bundled FFmpeg can use its built-in perceptual scaler without libzimg; if FFmpeg cannot decode a local HDR source (for example AV1 without a usable native decoder), the worker retries conversion through WebCodecs and an SDR canvas. All paths keep the original HDR media for export.
- The app reuses its local media server and approved-file policy. Disk cache entries are source-versioned and bounded; no source media is changed. Long previews use a lower target bitrate to leave room for both inputs. Actual file size and conversion time depend on the encoder and footage.
- Export, waveform, timeline media identity and persistence still read the original. The original size is also used for export resolution choices and crop fields. Unsupported conversions, including detected transparency, use the originals. If only the webcam cannot be transcoded or decoded, it continues using its original.
- Generation uses encoding resources and disk space. Proxy playback does not accelerate final export.
- In a development build, **Settings → Dev → Preview proxy diagnostics** reports the last editor preview backend or the stage at which preparation failed. Diagnostics never include a media path or signed URL.

## Verify

1. Open a long local recording with screen video and, ideally, webcam. Seek around a cut before and after toggling the proxies with the preview paused.
2. With the mode on, check that the source-resolution export option still shows the original dimensions. Save and reopen the project; the source paths must remain the originals.
3. Cancel a first-time preparation. The original preview should still work, and no incomplete proxy should be played.

Renderer-only automation covers the preview switch; the benchmark uses synthetic media and reports the conversion cost separately from seek latency. Real long projects, GPU/codec support across systems, and native capture are separate checks.
