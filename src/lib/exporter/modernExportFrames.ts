import type { ModernExportAttempt, ModernExportFramePlan } from "./modernExportAttemptTypes";
import { getNowMs } from "./modernExportConstants";
import type { ModernExportHooks } from "./modernExportHooks";
import type { ModernExportSession } from "./modernExportSession";

type Hooks = Pick<ModernExportHooks, "encodeRenderedFrame" | "encodeRenderedFrameNative">;

type Session = Pick<
	ModernExportSession,
	| "sourceVideoInfo"
	| "browser"
	| "cancelled"
	| "capture"
	| "config"
	| "metrics"
	| "native"
	| "progress"
>;

export async function renderExportFrames(
	session: Session,
	hooks: Hooks,
	control: ModernExportAttempt,
	plan: ModernExportFramePlan,
): Promise<void> {
	const { useNativeEncoder, totalFrames } = plan;

	// Resampling may deliver one decoded frame several times. Only reuse the
	// finished composition when every layer is independent of output time.
	const { config } = session;
	const canHold =
		!useNativeEncoder &&
		session.sourceVideoInfo &&
		session.sourceVideoInfo.frameRate < config.frameRate &&
		!config.zoomRegions?.length &&
		!config.annotationRegions?.length &&
		!config.autoCaptions?.length &&
		!config.webcamUrl &&
		!config.webcam?.enabled &&
		// Click effects can animate even with a hidden cursor.
		!config.cursorTelemetry?.length &&
		config.wallpaper?.startsWith("#");
	const held: { source?: VideoFrame; snapshot?: VideoFrame } = {};

	const frameDuration = 1_000_000 / session.config.frameRate; // in microseconds
	let frameIndex = 0;
	session.progress.exportStartTimeMs = getNowMs();
	session.progress.lastThroughputLogTimeMs = session.progress.exportStartTimeMs;
	session.progress.lastProgressSampleTimeMs = session.progress.exportStartTimeMs;
	session.progress.lastProgressSampleFrame = 0;
	session.progress.displayedRenderFps = 0;
	session.capture.resetCheck();
	// Raw FFmpeg input reads pixels directly and does not create an encoder VideoFrame.
	const checkCapture = !(useNativeEncoder && session.native.nativeInputMode === "rawvideo");
	const decodeLoopStartedAt = getNowMs();

	try {
		session.config.onStage?.("decode-frame", 0);
		await session.browser.streamingDecoder!.decodeAll(
			session.config.frameRate,
			session.config.trimRegions,
			session.config.speedRegions,
			async (videoFrame, _exportTimestampUs, sourceTimestampMs, cursorTimestampMs) => {
				const callbackStartedAt = getNowMs();
				try {
					if (session.cancelled) {
						return;
					}

					const timestamp = frameIndex * frameDuration;
					const sourceTimestampUs = sourceTimestampMs * 1000;
					const cursorTimestampUs = cursorTimestampMs * 1000;
					session.config.onStage?.("render-frame", frameIndex);
					const renderStartedAt = getNowMs();
					control.inRendererStage = true;
					try {
						if (
							!held.snapshot ||
							videoFrame !== held.source ||
							session.capture.shouldCheck(frameIndex)
						) {
							held.snapshot?.close();
							held.snapshot = undefined;
							await session.browser.renderer!.renderFrame(
								videoFrame,
								sourceTimestampUs,
								cursorTimestampUs,
								frameDuration,
								timestamp,
							);
							// A confirmed capture failure can recover through another renderer.
							session.capture.verify(
								frameIndex,
								() => session.browser.renderer!.getCanvas(),
								{ checkCapture },
							);
							if (canHold && videoFrame) {
								// The WebGL drawing buffer may be cleared after presentation.
								held.snapshot = session.capture.createFrame(
									session.browser.renderer!.getCanvas(),
									{ timestamp, duration: frameDuration },
								);
								held.source = videoFrame;
							}
						}
					} finally {
						session.metrics.renderFrameTimeMs += getNowMs() - renderStartedAt;
					}
					control.inRendererStage = false;

					if (session.cancelled) {
						return;
					}

					session.config.onStage?.(
						useNativeEncoder ? "submit-native-frame" : "encode-frame",
						frameIndex,
					);
					if (useNativeEncoder) {
						control.inNativeStage = true;
						await hooks.encodeRenderedFrameNative(timestamp, frameDuration, frameIndex);
						control.inNativeStage = false;
					} else {
						await hooks.encodeRenderedFrame(
							timestamp,
							frameDuration,
							frameIndex,
							held.snapshot,
						);
					}
					frameIndex++;
					session.metrics.processedFrameCount = frameIndex;
					session.progress.reportProgress(frameIndex, totalFrames, "extracting");
					session.config.onStage?.("decode-frame", frameIndex);
				} finally {
					session.metrics.frameCallbackTimeMs += getNowMs() - callbackStartedAt;
				}
			},
			session.config.clipRegions,
		);
	} finally {
		held.snapshot?.close();
		session.metrics.decodeLoopTimeMs = getNowMs() - decodeLoopStartedAt;
	}
}
