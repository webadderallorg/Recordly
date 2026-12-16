# Preview proxies

Related issue: [#1432](https://github.com/webadderallorg/Recordly/issues/1432), proxy preview only.

In an open local project, choose **Prepare preview proxies**, then **Use preview proxies**. The first action prepares the screen proxy followed by the webcam proxy if there is one. The second pauses playback and switches the preview at the current timeline position. **Use original videos** switches back. Projects do not store proxy paths or enable the mode for the next editor session.

- The Mediabunny worker uses a range-capable local source and streams positional MP4 writes with backpressure. Footage fits within 1280 × 720 (720 × 1280 for portrait), with frequent keyframes and the source frame timing. The temporary file is discarded on cancellation or conversion failure.
- The app reuses its local media server and approved-file policy. Disk cache entries are source-versioned and bounded; no source media is changed. Long previews use a lower target bitrate to leave room for both inputs. Actual file size and conversion time depend on the encoder and footage.
- Export, waveform, timeline media identity and persistence still read the original. The original size is also used for export resolution choices and crop fields. Unsupported conversions, including detected HDR or transparency, use the originals. If only the webcam cannot be transcoded or decoded, it continues using its original.
- Generation is opt-in because it takes time, disk space and encoding resources. This is not export monitoring and makes no claim to speed up final export.

## Verify

1. Open a long local recording with screen video and, ideally, webcam. Seek around a cut before and after toggling the proxies with the preview paused.
2. With the mode on, check that the source-resolution export option still shows the original dimensions. Save and reopen the project; the source paths must remain the originals.
3. Cancel a first-time preparation. The original preview should still work, and no incomplete proxy should be played.

Renderer-only automation covers the preview switch; the benchmark uses synthetic media and reports the conversion cost separately from seek latency. Real long projects, GPU/codec support across systems, and native capture are separate checks.
