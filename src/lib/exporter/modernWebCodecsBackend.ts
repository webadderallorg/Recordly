import {
	getExportBackpressureProfile,
	getPreferredWebCodecsLatencyModes,
	getWebCodecsKeyFrameInterval,
} from "./exportTuning";
import { getExportFinalizationIdleTimeoutMs } from "./finalizationTimeout";
import { ENCODER_PROGRESS_TIMEOUT_MS, getNowMs } from "./modernExportConstants";
import { markWebCodecsEncoderFailure } from "./modernExportEncoderFailure";
import type { ModernExportHooks } from "./modernExportHooks";
import type { ModernExportSession } from "./modernExportSession";
import {
	getOrderedSupportedMp4EncoderCandidates,
	isVideoEncoderProbeTimeout,
	probeVideoEncoderSupport,
	type SupportedMp4EncoderPath,
} from "./mp4Support";
import { ENCODED_H264_COLOR_SPACE_FALLBACK } from "./videoColorSpace";

type Hooks = Pick<ModernExportHooks, never>;

type Session = Pick<
	ModernExportSession,
	| "browser"
	| "cancelled"
	| "capture"
	| "config"
	| "flow"
	| "hardwareEncoderProbeTimedOut"
	| "metrics"
	| "throwIfCancelled"
>;

export async function encodeRenderedFrame(
	session: Session,
	_hooks: Hooks,
	timestamp: number,
	frameDuration: number,
	frameIndex: number,
	snapshot?: VideoFrame,
): Promise<void> {
	const muxTimeout = getExportFinalizationIdleTimeoutMs({});
	let idleSince = getNowMs();
	let previousBacklog = session.flow.getCurrentEncodeBacklog();
	while (
		session.browser.encoder &&
		session.flow.getCurrentEncodeBacklog() >= session.flow.webCodecsEncodeQueueLimit &&
		!session.cancelled
	) {
		const encodeWaitStartedAt = getNowMs();
		session.metrics.encodeWaitEvents++;
		await session.flow.waitForEncodeCapacity();
		session.metrics.encodeWaitTimeMs += getNowMs() - encodeWaitStartedAt;
		const backlog = session.flow.getCurrentEncodeBacklog();
		// An active muxer write holds a slot but cannot be repaired by switching encoders.
		const muxStarted = session.flow.muxWriteStartedAt;
		if (muxStarted !== null) {
			if (getNowMs() - muxStarted >= muxTimeout) {
				throw new Error("Timed out writing a video chunk to the MP4 muxer");
			}
			idleSince = getNowMs();
		} else if (backlog < previousBacklog) idleSince = getNowMs();
		if (getNowMs() - idleSince >= ENCODER_PROGRESS_TIMEOUT_MS) {
			throw markWebCodecsEncoderFailure(
				new Error("WebCodecs encoder made no progress for 30 seconds"),
			);
		}
		previousBacklog = backlog;
	}

	session.throwIfCancelled();
	const encoder = session.browser.encoder;
	if (encoder?.state !== "configured") {
		throw markWebCodecsEncoderFailure(
			new Error(
				`WebCodecs encoder unavailable at frame ${frameIndex} (${encoder?.state ?? "missing"})`,
			),
		);
	}
	const exportFrame = snapshot
		? new VideoFrame(snapshot, { timestamp, duration: frameDuration })
		: session.capture.createFrame(session.browser.renderer!.getCanvas(), {
				timestamp,
				duration: frameDuration,
			});

	try {
		session.metrics.peakEncodeQueueSize = Math.max(
			session.metrics.peakEncodeQueueSize,
			encoder.encodeQueueSize,
			session.flow.encodeQueue,
		);
		session.flow.encodeQueue++;
		encoder.encode(exportFrame, {
			keyFrame: frameIndex % Math.max(session.flow.keyFrameInterval, 1) === 0,
		});
		session.metrics.peakEncodeQueueSize = Math.max(
			session.metrics.peakEncodeQueueSize,
			encoder.encodeQueueSize,
			session.flow.encodeQueue,
		);
	} catch (error) {
		throw markWebCodecsEncoderFailure(error);
	} finally {
		exportFrame.close();
	}
}

export async function initializeEncoder(
	session: Session,
	hooks: Hooks,
): Promise<SupportedMp4EncoderPath> {
	session.throwIfCancelled();
	session.metrics.recordBackendAttempt({ route: "webcodecs", status: "attempted" });
	session.flow.encodeQueue = 0;
	session.flow.muxWriteStartedAt = null;
	session.flow.keyFrameInterval = getWebCodecsKeyFrameInterval(
		session.config.frameRate,
		session.config.encodingMode,
	);
	session.flow.pendingMuxing = Promise.resolve();
	session.flow.chunkCount = 0;
	let videoDescription: Uint8Array | undefined;

	const encoderCandidates = getEncoderCandidates(session, hooks);
	const latencyModePreferences = getPreferredWebCodecsLatencyModes(session.config.encodingMode);

	let resolvedCodec: string | null = null;

	const encoder = new VideoEncoder({
		output: (chunk, meta) => {
			if (session.browser.encoder !== encoder) return;
			// Capture decoder config metadata from encoder output
			if (meta?.decoderConfig?.description && !videoDescription) {
				const desc = meta.decoderConfig.description;
				videoDescription = ArrayBuffer.isView(desc)
					? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength)
					: new Uint8Array(desc);
				session.browser.videoDescription = videoDescription;
			}
			// Capture colorSpace from encoder metadata if provided
			if (meta?.decoderConfig?.colorSpace && !session.browser.videoColorSpace) {
				session.browser.videoColorSpace = meta.decoderConfig.colorSpace;
			}

			// Stream chunks to muxer in order without retaining an ever-growing promise array
			const isFirstChunk = session.flow.chunkCount === 0;
			session.flow.chunkCount++;

			session.flow.pendingMuxing = session.flow.pendingMuxing.then(async () => {
				if (session.browser.encoder !== encoder) return;
				session.flow.muxWriteStartedAt = getNowMs();
				try {
					if (isFirstChunk && session.browser.videoDescription) {
						// Add decoder config for the first chunk
						const colorSpace =
							session.browser.videoColorSpace || ENCODED_H264_COLOR_SPACE_FALLBACK;

						const metadata: EncodedVideoChunkMetadata = {
							decoderConfig: {
								codec: resolvedCodec ?? (session.config.codec || "avc1.640033"),
								codedWidth: session.config.width,
								codedHeight: session.config.height,
								description: session.browser.videoDescription,
								colorSpace,
							},
						};

						await session.browser.muxer!.addVideoChunk(chunk, metadata);
					} else {
						await session.browser.muxer!.addVideoChunk(chunk, meta);
					}
				} catch (error) {
					if (session.browser.encoder !== encoder) return;
					console.error("Muxing error:", error);
					const muxingError = error instanceof Error ? error : new Error(String(error));
					if (!session.browser.encoderError) {
						session.browser.encoderError = muxingError;
					}
					session.cancelled = true;
				} finally {
					// A slow sink still owns the encoded chunk. Count it until the write
					// completes so queued promises cannot retain an entire recording.
					if (session.browser.encoder === encoder) {
						session.flow.muxWriteStartedAt = null;
						session.flow.encodeQueue--;
						session.flow.notifyEncodeCapacityAvailable();
					}
				}
			});
		},
		error: (error) => {
			if (session.browser.encoder !== encoder) return;
			console.error(
				`[VideoExporter] Encoder error (codec: ${resolvedCodec}, ${session.config.width}x${session.config.height}):`,
				error,
			);
			session.browser.encoderError = markWebCodecsEncoderFailure(error);
			session.cancelled = true;
			session.flow.notifyEncodeCapacityAvailable();
		},
	});

	session.browser.encoder = encoder;
	const baseConfig: Omit<VideoEncoderConfig, "codec" | "hardwareAcceleration" | "latencyMode"> = {
		width: session.config.width,
		height: session.config.height,
		bitrate: session.config.bitrate,
		framerate: session.config.frameRate,
		bitrateMode: "variable",
	};

	let hardwareTimeout: DOMException | undefined;
	for (const candidate of encoderCandidates) {
		const hardware = candidate.hardwareAcceleration === "prefer-hardware";
		if (hardware && hardwareTimeout) continue;
		for (const latencyMode of latencyModePreferences) {
			session.throwIfCancelled();
			const config: VideoEncoderConfig = {
				...baseConfig,
				codec: candidate.codec,
				hardwareAcceleration: candidate.hardwareAcceleration,
				latencyMode,
			};
			let support: VideoEncoderSupport;
			try {
				support = await probeVideoEncoderSupport(config);
			} catch (error) {
				session.metrics.recordBackendAttempt({
					route: "webcodecs",
					status: "failed",
					codec: config.codec,
					hardwareAcceleration: config.hardwareAcceleration,
					latencyMode,
					reason: error instanceof Error ? error.message : String(error),
				});
				if (hardware && isVideoEncoderProbeTimeout(error)) {
					session.hardwareEncoderProbeTimedOut = true;
					hardwareTimeout = error;
					break;
				}
				throw error;
			}
			session.throwIfCancelled();
			if (support.supported) {
				resolvedCodec = candidate.codec;
				session.metrics.encodeBackend = "webcodecs";
				session.metrics.encoderName = `${candidate.codec}/${candidate.hardwareAcceleration}/${latencyMode}`;
				console.log(
					`[VideoExporter] Using ${candidate.hardwareAcceleration} ${latencyMode} encoder path with codec ${candidate.codec}`,
				);
				try {
					session.browser.encoder.configure(config);
				} catch (error) {
					session.metrics.recordBackendAttempt({
						route: "webcodecs",
						status: "failed",
						codec: config.codec,
						hardwareAcceleration: config.hardwareAcceleration,
						latencyMode,
						reason: error instanceof Error ? error.message : String(error),
					});
					throw markWebCodecsEncoderFailure(error);
				}
				// Encoder probing can select quality latency even for a realtime request.
				// Size the queue for the selected encoder before the first frame arrives.
				session.flow.webCodecsEncodeQueueLimit =
					session.config.maxEncodeQueue ??
					getExportBackpressureProfile({
						encodeBackend: "webcodecs",
						width: session.config.width,
						height: session.config.height,
						frameRate: session.config.frameRate,
						encodingMode: session.config.encodingMode,
						latencyMode,
					}).maxEncodeQueue;
				console.log("[VideoExporter] WebCodecs tuning", {
					encodingMode: session.config.encodingMode ?? "balanced",
					keyFrameInterval: session.flow.keyFrameInterval,
					latencyModes: latencyModePreferences,
					queueLimit: session.flow.webCodecsEncodeQueueLimit,
				});

				session.metrics.diagnosticEncoder = {
					api: "webcodecs",
					codec: config.codec,
					hardwareAcceleration: config.hardwareAcceleration,
					latencyMode: config.latencyMode,
					hardwareEncoder: "not-exposed-by-webcodecs",
				};
				session.metrics.diagnosticMuxer = "mediabunny";
				session.metrics.recordBackendAttempt({
					route: "webcodecs",
					status: "selected",
					codec: config.codec,
					hardwareAcceleration: config.hardwareAcceleration,
					latencyMode,
				});
				return candidate;
			}

			session.metrics.recordBackendAttempt({
				route: "webcodecs",
				status: "unavailable",
				codec: config.codec,
				hardwareAcceleration: config.hardwareAcceleration,
				latencyMode,
				reason: "config-not-supported",
			});
			console.warn(
				`[VideoExporter] Encoder path ${candidate.codec}/${candidate.hardwareAcceleration}/${latencyMode} is not supported (${session.config.width}x${session.config.height}), trying next...`,
			);
		}
	}

	if (hardwareTimeout) throw hardwareTimeout;
	throw new Error(
		`Video encoding not supported on this system. ` +
			`Tried encoder paths: ${encoderCandidates
				.map((candidate) => `${candidate.codec}/${candidate.hardwareAcceleration}`)
				.join(", ")} at ${session.config.width}x${session.config.height}. ` +
			`Your browser or hardware may not support H.264 encoding at this resolution. ` +
			`Try exporting at a lower quality setting.`,
	);
}

export function getEncoderCandidates(session: Session, _hooks: Hooks): SupportedMp4EncoderPath[] {
	const candidates = getOrderedSupportedMp4EncoderCandidates({
		codec: session.config.codec,
		preferredEncoderPath: session.config.preferredEncoderPath,
	});
	return session.config.forceSoftwareEncoding || session.hardwareEncoderProbeTimedOut
		? candidates.filter((candidate) => candidate.hardwareAcceleration === "prefer-software")
		: candidates;
}
