import {
	EncodedPacket,
	EncodedVideoPacketSource,
	Mp4OutputFormat,
	Output,
	StreamTarget,
} from "mediabunny";
import { ENCODED_H264_COLOR_SPACE_FALLBACK } from "@/lib/exporter/videoColorSpace";
import {
	getWebcamQualityConfig,
	type WebcamQualityConfig,
	type WebcamQualityPreset,
} from "@/lib/webcamQuality";

const WEBCAM_STREAM_CHUNK_BYTES = 16 * 1024 * 1024;
const KEYFRAME_INTERVAL_SECONDS = 2;
const MAX_ENCODE_QUEUE = 6;
const ENCODE_QUEUE_POLL_MS = 2;
const MIN_BITRATE = 4_000_000;
const MAX_BITRATE = 30_000_000;
const FALLBACK_FRAME_RATE = 30;

// Main profile first: it starts instantly on both software and hardware
// encoders, while the High profile hardware path can stall for ~2s before its
// first frame. Baseline stays last as a compatibility fallback.
const H264_CODEC_CANDIDATES = [
	"avc1.4d4033",
	"avc1.640033",
	"avc1.420033",
	"avc1.4d401f",
	"avc1.42001f",
] as const;

// Prefer software first so webcam encoding never competes with the native
// ScreenCaptureKit hardware encoder that records the screen at the same time.
// Hardware remains the fallback when software H.264 is unavailable.
const HARDWARE_ACCELERATION_CANDIDATES = ["prefer-software", "prefer-hardware"] as const;

function nowMs(): number {
	return typeof performance !== "undefined" && typeof performance.now === "function"
		? performance.now()
		: Date.now();
}

type MediaStreamTrackProcessorLike = {
	readable: ReadableStream<VideoFrame>;
};

type MediaStreamTrackProcessorConstructor = new (init: {
	track: MediaStreamTrack;
	maxBufferSize?: number;
}) => MediaStreamTrackProcessorLike;

type WebcamEncoderConfig = VideoEncoderConfig;

export type WebcamRecordingCallbacks = {
	writeAt: (position: number, chunk: Uint8Array) => Promise<void>;
	finalize: (options: { mimeType?: string; durationMs?: number }) => Promise<{
		success: boolean;
		path?: string;
		error?: string;
	}>;
	discard: () => Promise<void>;
	isDiscarded: () => boolean;
};

function normalizeEvenDimension(value: number | undefined, fallback: number): number {
	const resolved =
		typeof value === "number" && Number.isFinite(value) && value > 0
			? Math.floor(value)
			: fallback;
	return Math.max(2, resolved - (resolved % 2));
}

function getTrackProcessorConstructor(): MediaStreamTrackProcessorConstructor | null {
	const candidate = (
		globalThis as unknown as {
			MediaStreamTrackProcessor?: MediaStreamTrackProcessorConstructor;
		}
	).MediaStreamTrackProcessor;
	return typeof candidate === "function" ? candidate : null;
}

export function canUseWebCodecsWebcamRecorder(): boolean {
	return (
		typeof VideoEncoder !== "undefined" &&
		typeof VideoEncoder.isConfigSupported === "function" &&
		getTrackProcessorConstructor() !== null
	);
}

/**
 * Request the webcam at the requested preset. The first attempt asks for the
 * preset as a floor (`min` width/height) so Chromium stops silently handing
 * back 640x480; if the camera cannot satisfy it we relax to `ideal` and, as a
 * last resort, fall back to the default camera if the selected one vanished.
 */
export async function acquireWebcamStream(options: {
	deviceId?: string;
	quality: WebcamQualityPreset;
}): Promise<{ stream: MediaStream; quality: WebcamQualityConfig }> {
	const quality = getWebcamQualityConfig(options.quality);
	const buildConstraints = (
		deviceId: string | undefined,
		requirePresetResolution: boolean,
	): MediaStreamConstraints => {
		const width: MediaTrackConstraints["width"] = requirePresetResolution
			? { min: quality.width, ideal: quality.width }
			: { ideal: quality.width };
		const height: MediaTrackConstraints["height"] = requirePresetResolution
			? { min: quality.height, ideal: quality.height }
			: { ideal: quality.height };
		const video: MediaTrackConstraints = {
			width,
			height,
			frameRate: { ideal: quality.frameRate, max: quality.frameRate },
		};
		if (deviceId) {
			video.deviceId = { exact: deviceId };
		}
		return { video, audio: false };
	};

	const attempts: MediaStreamConstraints[] = [
		buildConstraints(options.deviceId, true),
		buildConstraints(options.deviceId, false),
	];
	if (options.deviceId) {
		attempts.push(buildConstraints(undefined, false));
	}

	let lastError: unknown = null;
	for (const constraints of attempts) {
		try {
			const stream = await navigator.mediaDevices.getUserMedia(constraints);
			if (stream.getVideoTracks().length === 0) {
				stream.getTracks().forEach((track) => track.stop());
				continue;
			}
			return { stream, quality };
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError instanceof Error ? lastError : new Error("Unable to access webcam");
}

/**
 * WebCodecs webcam recorder backed by `VideoEncoder` and a streaming MP4
 * muxer. Replaces the MediaRecorder path, which software-encoded H.264
 * Baseline and dropped to ~10fps at 1080p+.
 */
export class WebCodecsWebcamRecorder {
	readonly stream: MediaStream;
	private readonly quality: WebcamQualityConfig;
	private readonly callbacks: WebcamRecordingCallbacks;

	private encoderConfig: WebcamEncoderConfig | null = null;
	private encoderCodec = "";
	private encoderWidth = 0;
	private encoderHeight = 0;
	private frameRate = FALLBACK_FRAME_RATE;
	private keyFrameInterval = FALLBACK_FRAME_RATE * KEYFRAME_INTERVAL_SECONDS;

	private encoder: VideoEncoder | null = null;
	private output: Output | null = null;
	private videoSource: EncodedVideoPacketSource | null = null;
	private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
	private pumpPromise: Promise<void> | null = null;
	private muxQueue: Promise<void> = Promise.resolve();

	private started = false;
	private stopping = false;
	private paused = false;
	private pauseStartedAtMs: number | null = null;
	private accumulatedPausedUs = 0;
	private baseFrameTimestampUs: number | null = null;
	private lastTimestampUs = -1;
	private frameIndex = 0;

	private firstMuxChunk = true;
	private videoDescription: Uint8Array | null = null;
	private videoColorSpace: VideoColorSpaceInit | null = null;
	private encoderError: Error | null = null;

	private stopPromise: Promise<string | null> | null = null;
	private discardPromise: Promise<void> | null = null;
	private discarded = false;
	private stagingCanvas: OffscreenCanvas | null = null;
	private stagingContext: OffscreenCanvasRenderingContext2D | null = null;

	constructor(
		stream: MediaStream,
		quality: WebcamQualityPreset,
		callbacks: WebcamRecordingCallbacks,
	) {
		this.stream = stream;
		this.quality = getWebcamQualityConfig(quality);
		this.callbacks = callbacks;
	}

	isStarted(): boolean {
		return this.started;
	}

	async prepare(): Promise<void> {
		await this.resolveEncoderConfig();
		await this.initializeMuxer();
	}

	private async resolveEncoderConfig(): Promise<void> {
		const track = this.stream.getVideoTracks()[0];
		const settings = track?.getSettings();
		this.encoderWidth = normalizeEvenDimension(settings?.width, this.quality.width);
		this.encoderHeight = normalizeEvenDimension(settings?.height, this.quality.height);
		const reportedFps = settings?.frameRate;
		this.frameRate =
			typeof reportedFps === "number" && Number.isFinite(reportedFps) && reportedFps > 0
				? Math.max(1, Math.min(this.quality.frameRate, Math.round(reportedFps)))
				: this.quality.frameRate;
		this.keyFrameInterval = Math.max(1, Math.round(this.frameRate * KEYFRAME_INTERVAL_SECONDS));

		const requestedPixels = this.quality.width * this.quality.height;
		const actualPixels = this.encoderWidth * this.encoderHeight;
		const bitrateScale = Math.min(2, Math.max(0.75, actualPixels / requestedPixels));
		const bitrate = Math.max(
			MIN_BITRATE,
			Math.min(MAX_BITRATE, Math.round(this.quality.bitrate * bitrateScale)),
		);

		const baseConfig = {
			width: this.encoderWidth,
			height: this.encoderHeight,
			bitrate,
			framerate: this.frameRate,
			latencyMode: "realtime" as const,
			bitrateMode: "variable" as const,
		};

		for (const hardwareAcceleration of HARDWARE_ACCELERATION_CANDIDATES) {
			for (const codec of H264_CODEC_CANDIDATES) {
				const candidate: WebcamEncoderConfig = {
					...baseConfig,
					codec,
					hardwareAcceleration,
				};
				try {
					const support = await VideoEncoder.isConfigSupported(candidate);
					if (support.supported) {
						this.encoderConfig = candidate;
						this.encoderCodec = codec;
						return;
					}
				} catch {
					// Try the next codec/acceleration pair.
				}
			}
		}

		throw new Error(
			`WebCodecs H.264 encoding is unavailable at ${this.encoderWidth}x${this.encoderHeight}@${this.frameRate}fps`,
		);
	}

	private async initializeMuxer(): Promise<void> {
		if (
			typeof window === "undefined" ||
			typeof window.electronAPI?.writeWebcamChunk !== "function"
		) {
			throw new Error("webcam chunk writer IPC is unavailable");
		}
		const writableStream = new WritableStream<{
			type: "write";
			data: Uint8Array;
			position: number;
		}>({
			write: async (chunk) => {
				if (chunk.type !== "write") {
					return;
				}
				await this.callbacks.writeAt(chunk.position, chunk.data);
			},
		});
		const target = new StreamTarget(writableStream, {
			chunked: true,
			chunkSize: WEBCAM_STREAM_CHUNK_BYTES,
		});
		this.output = new Output({
			format: new Mp4OutputFormat({ fastStart: false }),
			target,
		});
		this.videoSource = new EncodedVideoPacketSource("avc");
		this.output.addVideoTrack(this.videoSource, { frameRate: this.frameRate });
		await this.output.start();
	}

	start(): void {
		if (this.started) {
			return;
		}
		if (!this.encoderConfig) {
			throw new Error("Webcam recorder was not prepared");
		}
		const Processor = getTrackProcessorConstructor();
		const track = this.stream.getVideoTracks()[0];
		if (!Processor || !track) {
			throw new Error("Webcam track or MediaStreamTrackProcessor is unavailable");
		}

		this.started = true;
		this.stopping = false;
		this.paused = false;
		this.pauseStartedAtMs = null;
		this.accumulatedPausedUs = 0;
		this.baseFrameTimestampUs = null;
		this.lastTimestampUs = -1;
		this.frameIndex = 0;

		const encoder = new VideoEncoder({
			output: (chunk, meta) => this.handleEncodedChunk(chunk, meta),
			error: (error) => {
				this.encoderError = error instanceof Error ? error : new Error(String(error));
			},
		});
		this.encoder = encoder;
		encoder.configure(this.encoderConfig);

		const processor = new Processor({ track, maxBufferSize: 2 });
		this.reader = processor.readable.getReader();
		this.pumpPromise = this.pumpFrames(this.reader);
	}

	pause(): void {
		if (!this.started || this.stopping || this.paused) {
			return;
		}
		this.paused = true;
		this.pauseStartedAtMs = nowMs();
	}

	resume(): void {
		if (!this.started || this.stopping || !this.paused) {
			return;
		}
		if (this.pauseStartedAtMs !== null) {
			this.accumulatedPausedUs += Math.max(
				0,
				Math.round((nowMs() - this.pauseStartedAtMs) * 1000),
			);
		}
		this.pauseStartedAtMs = null;
		this.paused = false;
	}

	/**
	 * Map the camera frame's own capture timestamp onto the recording timeline.
	 * This keeps timestamps tied to real capture cadence instead of whenever the
	 * encoder loop happened to run, and subtracts paused intervals.
	 */
	private nextTimestampUs(frameTimestampUs: number): number {
		const nominalFrameUs = Math.max(1, Math.round(1_000_000 / this.frameRate));
		let timestampUs: number;
		if (
			Number.isFinite(frameTimestampUs) &&
			this.baseFrameTimestampUs !== null &&
			Number.isFinite(this.baseFrameTimestampUs)
		) {
			timestampUs = Math.round(
				frameTimestampUs - this.baseFrameTimestampUs - this.accumulatedPausedUs,
			);
		} else if (this.lastTimestampUs < 0) {
			timestampUs = 0;
		} else {
			timestampUs = this.lastTimestampUs + nominalFrameUs;
		}
		if (!Number.isFinite(timestampUs)) {
			timestampUs = 0;
		}
		if (this.lastTimestampUs >= 0 && timestampUs <= this.lastTimestampUs) {
			timestampUs = this.lastTimestampUs + nominalFrameUs;
		}
		timestampUs = Math.max(0, timestampUs);
		this.lastTimestampUs = timestampUs;
		return timestampUs;
	}

	/**
	 * Wait for the encoder queue to drain instead of dropping frames. Dropping
	 * turns the recording into a slideshow with long timestamp gaps.
	 */
	private waitForEncodeCapacity(encoder: VideoEncoder): Promise<void> {
		if (encoder.encodeQueueSize < MAX_ENCODE_QUEUE) {
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			const check = () => {
				if (
					this.stopping ||
					this.paused ||
					this.encoderError ||
					encoder.state !== "configured" ||
					encoder.encodeQueueSize < MAX_ENCODE_QUEUE
				) {
					resolve();
					return;
				}
				setTimeout(check, ENCODE_QUEUE_POLL_MS);
			};
			setTimeout(check, ENCODE_QUEUE_POLL_MS);
		});
	}

	private buildFrameForEncoder(frame: VideoFrame, timestampUs: number): VideoFrame {
		const durationUs = Math.round(1_000_000 / this.frameRate);
		const sameSize =
			frame.displayWidth === this.encoderWidth && frame.displayHeight === this.encoderHeight;
		if (sameSize) {
			return new VideoFrame(frame, { timestamp: timestampUs, duration: durationUs });
		}

		if (frame.displayWidth >= this.encoderWidth && frame.displayHeight >= this.encoderHeight) {
			return new VideoFrame(frame, {
				timestamp: timestampUs,
				duration: durationUs,
				visibleRect: {
					x: 0,
					y: 0,
					width: this.encoderWidth,
					height: this.encoderHeight,
				},
			});
		}

		if (!this.stagingCanvas) {
			this.stagingCanvas = new OffscreenCanvas(this.encoderWidth, this.encoderHeight);
			this.stagingContext = this.stagingCanvas.getContext("2d");
		}
		const context = this.stagingContext;
		if (!context) {
			throw new Error("Unable to create webcam staging canvas");
		}
		context.drawImage(frame, 0, 0, this.encoderWidth, this.encoderHeight);
		return new VideoFrame(this.stagingCanvas, { timestamp: timestampUs, duration: durationUs });
	}

	private async pumpFrames(reader: ReadableStreamDefaultReader<VideoFrame>): Promise<void> {
		try {
			while (!this.stopping) {
				const { value: frame, done } = await reader.read();
				if (done) {
					break;
				}
				if (!frame) {
					continue;
				}
				try {
					if (this.baseFrameTimestampUs === null && Number.isFinite(frame.timestamp)) {
						this.baseFrameTimestampUs = frame.timestamp;
					}
					const encoder = this.encoder;
					if (
						!this.started ||
						this.stopping ||
						this.paused ||
						this.encoderError ||
						!encoder ||
						encoder.state !== "configured"
					) {
						continue;
					}
					await this.waitForEncodeCapacity(encoder);
					if (
						this.stopping ||
						this.paused ||
						this.encoderError ||
						encoder.state !== "configured"
					) {
						continue;
					}

					const timestampUs = this.nextTimestampUs(frame.timestamp);
					const adjustedFrame = this.buildFrameForEncoder(frame, timestampUs);
					try {
						const keyFrame =
							this.frameIndex === 0 || this.frameIndex % this.keyFrameInterval === 0;
						encoder.encode(adjustedFrame, { keyFrame });
						this.frameIndex++;
					} finally {
						adjustedFrame.close();
					}
				} catch (error) {
					if (!this.encoderError) {
						this.encoderError =
							error instanceof Error ? error : new Error(String(error));
					}
				} finally {
					if (frame && typeof frame.close === "function") {
						try {
							frame.close();
						} catch {
							// Already closed after being consumed by the encoder path.
						}
					}
				}
			}
		} catch (error) {
			if (!this.stopping && !this.encoderError) {
				this.encoderError = error instanceof Error ? error : new Error(String(error));
			}
		}
	}

	private handleEncodedChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
		if (meta?.decoderConfig?.description && !this.videoDescription) {
			const description = meta.decoderConfig.description;
			this.videoDescription = ArrayBuffer.isView(description)
				? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
				: new Uint8Array(description);
		}
		if (meta?.decoderConfig?.colorSpace && !this.videoColorSpace) {
			this.videoColorSpace = meta.decoderConfig.colorSpace;
		}

		const isFirstChunk = this.firstMuxChunk;
		this.firstMuxChunk = false;
		this.muxQueue = this.muxQueue
			.then(async () => {
				const source = this.videoSource;
				if (!source) {
					return;
				}
				const packet = EncodedPacket.fromEncodedChunk(chunk);
				if (isFirstChunk && this.videoDescription) {
					const decoderConfig: VideoDecoderConfig = {
						codec: this.encoderCodec,
						codedWidth: this.encoderWidth,
						codedHeight: this.encoderHeight,
						description: this.videoDescription,
						colorSpace: this.videoColorSpace ?? ENCODED_H264_COLOR_SPACE_FALLBACK,
					};
					await source.add(packet, { decoderConfig });
				} else {
					await source.add(packet, meta);
				}
			})
			.catch((error) => {
				if (!this.encoderError) {
					this.encoderError = error instanceof Error ? error : new Error(String(error));
				}
			});
	}

	stop(): Promise<string | null> {
		if (!this.stopPromise) {
			this.stopPromise = this.finishStop();
		}
		return this.stopPromise;
	}

	private async finishStop(): Promise<string | null> {
		this.stopping = true;
		if (this.paused && this.pauseStartedAtMs !== null) {
			this.accumulatedPausedUs += Math.max(
				0,
				Math.round((nowMs() - this.pauseStartedAtMs) * 1000),
			);
			this.pauseStartedAtMs = null;
			this.paused = false;
		}

		if (this.reader) {
			try {
				await this.reader.cancel();
			} catch {
				// Ignore cancellation failures; the pump loop is stopping anyway.
			}
		}
		if (this.pumpPromise) {
			try {
				await this.pumpPromise;
			} catch {
				// Pump errors are captured in encoderError.
			}
		}

		if (!this.started) {
			await this.callbacks.discard();
			return null;
		}

		try {
			const encoder = this.encoder;
			if (encoder) {
				if (encoder.state === "configured") {
					await encoder.flush();
				}
				if (encoder.state !== "closed") {
					encoder.close();
				}
			}
			await this.muxQueue;
			if (this.encoderError) {
				throw this.encoderError;
			}
			if (!this.output) {
				throw new Error("Webcam muxer was not initialized");
			}
			if (this.discarded || this.callbacks.isDiscarded()) {
				try {
					await this.output.cancel();
				} catch {
					// Output may already be finalized or cancelled.
				}
				this.output = null;
				this.videoSource = null;
				await this.callbacks.discard();
				return null;
			}
			await this.output.finalize();
			this.output = null;
			this.videoSource = null;

			const result = await this.callbacks.finalize({ mimeType: "video/mp4" });
			return result.success ? (result.path ?? null) : null;
		} catch (error) {
			console.warn("Failed to finalize hardware webcam recording:", error);
			try {
				if (this.encoder && this.encoder.state !== "closed") {
					this.encoder.close();
				}
			} catch {
				// Encoder may already be closed.
			}
			try {
				await this.output?.cancel();
			} catch {
				// Output may already be finalized or cancelled.
			}
			this.output = null;
			this.videoSource = null;
			await this.callbacks.discard();
			return null;
		}
	}

	discard(): Promise<void> {
		if (!this.discardPromise) {
			this.discardPromise = this.doDiscard();
		}
		return this.discardPromise;
	}

	private async doDiscard(): Promise<void> {
		this.discarded = true;
		if (this.started && this.stopPromise) {
			await this.stopPromise;
			return;
		}
		this.stopping = true;
		if (this.reader) {
			try {
				await this.reader.cancel();
			} catch {
				// ignore
			}
		}
		try {
			if (this.encoder && this.encoder.state !== "closed") {
				this.encoder.close();
			}
		} catch {
			// ignore
		}
		try {
			await this.output?.cancel();
		} catch {
			// ignore
		}
		this.output = null;
		this.videoSource = null;
		await this.callbacks.discard();
	}
}
