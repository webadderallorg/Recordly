import type { WebDemuxer } from "web-demuxer";
import {
	type ClipRegion,
	findClipAtTimelineTime,
	getTimelineDurationMs,
	type SpeedRegion,
	type TrimRegion,
} from "@/components/video-editor/types";
import { getEffectiveVideoStreamDurationSeconds } from "@/lib/mediaTiming";
import { decodeVideoStream } from "./streamingDecodePipeline";
import type { ExportDiagnosticCallbacks } from "./types";
import { loadVideoDemuxerMetadata } from "./videoDemuxerMetadata";
import {
	buildClipDecodeRuns,
	computeVideoSegments,
	describeDecodeReads,
	sliceVideoSegmentsToFrameWindow,
	splitClipRunAtSourceGaps,
	splitVideoSegmentsBySpeed,
} from "./videoTimelineSegments";

const DEFAULT_MAX_DECODE_QUEUE = 12;
const DEFAULT_MAX_PENDING_FRAMES = 32;
// Seek rather than decode through more than this much unused source. Recordings put a
// keyframe every 0.5–7.5 s, so a seek never costs more than decoding a short gap.
const SOURCE_SEEK_GAP_SEC = 5;

import type { DecodedVideoInfo } from "./streamingDecoderSupport";

export {
	buildVideoDecodeFailure,
	type DecodedVideoInfo,
	getDecodedFrameStartupOffsetUs,
	getDecodedFrameTimelineOffsetUs,
	getVideoDecodeFailureCode,
	preserveFirstVideoDecodeFailure,
	type VideoDecodeFailureContext,
} from "./streamingDecoderSupport";

interface StreamingVideoDecoderLoadOptions {
	useFallbackMediaSource?: boolean;
}

/** Decoder retains ownership of the VideoFrame and closes it after use. */
type OnFrameCallback = (
	frame: VideoFrame | null,
	exportTimestampUs: number,
	sourceTimestampMs: number,
	cursorTimestampMs: number,
) => Promise<void>;

/**
 * Decodes video frames via web-demuxer + VideoDecoder in a single forward pass.
 * Way faster than seeking an HTMLVideoElement per frame.
 *
 * Frames in trimmed regions are decoded (needed for P/B-frame state) but discarded.
 * Kept frames are resampled to the target frame rate in a streaming pass.
 */
export class StreamingVideoDecoder {
	private demuxer: WebDemuxer | null = null;
	private decoder: VideoDecoder | null = null;
	private readonly abortController = new AbortController();
	private cancellationHandlers = new Set<() => void>();
	private metadata: DecodedVideoInfo | null = null;
	private pendingFrames: VideoFrame[] = [];
	private readonly maxDecodeQueue: number;
	private readonly maxPendingFrames: number;
	private readonly onDiagnostic?: ExportDiagnosticCallbacks["onDiagnostic"];
	private readonly forceSoftwareDecode: boolean;
	private readonly onSoftwareDecodeFallback?: () => void;
	private softwareDecodeFallback = false;

	private rememberSoftwareDecodeFallback = () => {
		this.softwareDecodeFallback = true;
		this.onSoftwareDecodeFallback?.();
	};

	private get cancelled() {
		return this.abortController.signal.aborted;
	}

	constructor(options?: {
		maxDecodeQueue?: number;
		maxPendingFrames?: number;
		onDiagnostic?: ExportDiagnosticCallbacks["onDiagnostic"];
		forceSoftwareDecode?: boolean;
		onSoftwareDecodeFallback?: () => void;
	}) {
		this.onDiagnostic = options?.onDiagnostic;
		this.forceSoftwareDecode = options?.forceSoftwareDecode === true;
		this.onSoftwareDecodeFallback = options?.onSoftwareDecodeFallback;
		this.maxDecodeQueue = Math.max(
			1,
			Math.floor(options?.maxDecodeQueue ?? DEFAULT_MAX_DECODE_QUEUE),
		);
		this.maxPendingFrames = Math.max(
			1,
			Math.floor(options?.maxPendingFrames ?? DEFAULT_MAX_PENDING_FRAMES),
		);
	}

	async loadMetadata(
		videoUrl: string,
		options: StreamingVideoDecoderLoadOptions = {},
	): Promise<DecodedVideoInfo> {
		if (this.decoder) {
			try {
				if (this.decoder.state === "configured") {
					this.decoder.close();
				}
			} catch {
				// Ignore cleanup errors while reloading metadata.
			}
			this.decoder = null;
		}

		this.discardDemuxer();
		this.metadata = null;
		this.softwareDecodeFallback = false;
		const { demuxer, mediaInfo } = await loadVideoDemuxerMetadata(
			videoUrl,
			this.abortController.signal,
			options.useFallbackMediaSource,
			this.onDiagnostic,
		);
		this.demuxer = demuxer;

		const videoStream = mediaInfo.streams.find((s) => s.codec_type_string === "video");
		const audioStream = mediaInfo.streams.find((s) => s.codec_type_string === "audio");
		const mediaStartTime =
			typeof mediaInfo.start_time === "number" && Number.isFinite(mediaInfo.start_time)
				? mediaInfo.start_time
				: 0;
		const streamStartTime =
			typeof videoStream?.start_time === "number" && Number.isFinite(videoStream.start_time)
				? videoStream.start_time
				: mediaStartTime;

		let frameRate = 60;
		let frameRateSource: DecodedVideoInfo["frameRateSource"] = "fallback";
		if (videoStream?.avg_frame_rate) {
			const parts = videoStream.avg_frame_rate.split("/");
			if (parts.length === 2) {
				const num = parseInt(parts[0], 10);
				const den = parseInt(parts[1], 10);
				if (den > 0 && num > 0) {
					frameRate = num / den;
					frameRateSource = "metadata";
				}
			}
		}

		this.metadata = {
			width: videoStream?.width || 1920,
			height: videoStream?.height || 1080,
			duration: mediaInfo.duration,
			mediaStartTime,
			streamStartTime,
			streamDuration:
				typeof videoStream?.duration === "number" && Number.isFinite(videoStream.duration)
					? videoStream.duration
					: undefined,
			frameRate,
			frameRateSource,
			codec: videoStream?.codec_string || "unknown",
			hasAudio: !!audioStream,
			audioCodec: audioStream?.codec_string,
			audioSampleRate:
				typeof audioStream?.sample_rate === "string"
					? Number.parseInt(audioStream.sample_rate, 10)
					: undefined,
		};

		const { width, height, duration, codec, hasAudio } = this.metadata;
		this.onDiagnostic?.("source-metadata", {
			width,
			height,
			duration,
			codec,
			hasAudio,
			frameRate,
			frameRateSource,
		});
		return this.metadata;
	}

	async decodeAll(
		targetFrameRate: number,
		trimRegions: TrimRegion[] | undefined,
		speedRegions: SpeedRegion[] | undefined,
		onFrame: OnFrameCallback,
		clipRegions?: ClipRegion[],
	): Promise<void> {
		if (!this.demuxer || !this.metadata) {
			throw new Error("Must call loadMetadata() before decodeAll()");
		}

		const owner = this;
		const context = {
			get demuxer() {
				return owner.demuxer;
			},
			discardDemuxer: () => this.discardDemuxer(),
			signal: this.abortController.signal,
			metadata: this.metadata,
			pendingFrames: this.pendingFrames,
			maxDecodeQueue: this.maxDecodeQueue,
			maxPendingFrames: this.maxPendingFrames,
			get forceSoftwareDecode() {
				return owner.forceSoftwareDecode || owner.softwareDecodeFallback;
			},
			onSoftwareDecodeFallback: this.rememberSoftwareDecodeFallback,
			onCancel(handler: () => void) {
				owner.cancellationHandlers.add(handler);
				return () => {
					owner.cancellationHandlers.delete(handler);
				};
			},
			get cancelled() {
				return owner.cancelled;
			},
			get decoder() {
				return owner.decoder;
			},
			set decoder(value) {
				owner.decoder = value;
			},
		};
		if (!clipRegions) {
			const segments = splitVideoSegmentsBySpeed(
				computeVideoSegments(
					getEffectiveVideoStreamDurationSeconds(this.metadata),
					trimRegions,
				),
				speedRegions,
			);
			// Trimmed timelines are one forward read from 0:00.
			this.onDiagnostic?.(
				"decode-plan",
				describeDecodeReads(segments.length ? [segments] : [], Number.POSITIVE_INFINITY),
			);
			await decodeVideoStream(context, targetFrameRate, trimRegions, speedRegions, onFrame);
			return;
		}
		let nextFrame = 0;
		const emitGapsUntil = async (endFrame: number) => {
			while (!this.cancelled && nextFrame < endFrame) {
				if (findClipAtTimelineTime((nextFrame * 1000) / targetFrameRate, clipRegions)) {
					throw new Error(`Missing decoded clip frame at output frame ${nextFrame}`);
				}
				await onFrame(null, (nextFrame * 1_000_000) / targetFrameRate, 0, 0);
				nextFrame++;
			}
		};
		const reads = buildClipDecodeRuns(clipRegions).flatMap((run) =>
			splitClipRunAtSourceGaps(run, SOURCE_SEEK_GAP_SEC),
		);
		this.onDiagnostic?.("decode-plan", describeDecodeReads(reads, SOURCE_SEEK_GAP_SEC));
		for (const segments of reads) {
			if (this.cancelled) break;
			const startSec = segments[0].startSec;
			await decodeVideoStream(
				context,
				targetFrameRate,
				undefined,
				undefined,
				async (frame, timestamp, source, cursor) => {
					await emitGapsUntil(Math.round((timestamp * targetFrameRate) / 1_000_000));
					if (this.cancelled) return;
					await onFrame(frame, timestamp, source, cursor);
					nextFrame++;
				},
				segments,
				// A clip deep in the source (a trimmed start, a reordered clip, or a recording
				// appended from the library) seeks instead of decoding everything before it.
				startSec > SOURCE_SEEK_GAP_SEC
					? {
							// One source-frame pre-roll, as in decodeSampleWindow.
							startSec: Math.max(0, startSec - 1 / this.metadata.frameRate),
							endSec: segments[segments.length - 1].endSec,
						}
					: undefined,
			);
		}
		await emitGapsUntil(
			Math.ceil(
				this.getEffectiveDuration(undefined, undefined, clipRegions) * targetFrameRate,
			),
		);
	}

	/** Decode only a consecutive window of export frames, seeking from nearby keyframes.
	 * Callbacks retain absolute export/source/cursor timestamps, including gap frames.
	 */
	async decodeSampleWindow(
		targetFrameRate: number,
		trimRegions: TrimRegion[] | undefined,
		speedRegions: SpeedRegion[] | undefined,
		onFrame: OnFrameCallback,
		clipRegions: ClipRegion[] | undefined,
		startFrame: number,
		frameCount: number,
	): Promise<void> {
		if (!this.demuxer || !this.metadata) {
			throw new Error("Must call loadMetadata() before decodeSampleWindow()");
		}
		if (
			!Number.isFinite(targetFrameRate) ||
			targetFrameRate <= 0 ||
			!Number.isInteger(startFrame) ||
			startFrame < 0 ||
			!Number.isInteger(frameCount) ||
			frameCount < 0
		) {
			throw new Error("Invalid video sample frame window");
		}
		const sourceSegments = clipRegions
			? buildClipDecodeRuns(clipRegions).flat()
			: splitVideoSegmentsBySpeed(
					computeVideoSegments(
						getEffectiveVideoStreamDurationSeconds(this.metadata),
						trimRegions,
					),
					speedRegions,
				);
		const segments = sliceVideoSegmentsToFrameWindow(
			sourceSegments,
			targetFrameRate,
			startFrame,
			frameCount,
		);
		const totalFrames = Math.ceil(
			this.getEffectiveDuration(trimRegions, speedRegions, clipRegions) * targetFrameRate,
		);
		const endFrame = Math.min(totalFrames, startFrame + frameCount);
		const owner = this;
		const context = {
			get demuxer() {
				return owner.demuxer;
			},
			discardDemuxer: () => this.discardDemuxer(),
			signal: this.abortController.signal,
			metadata: this.metadata,
			pendingFrames: this.pendingFrames,
			maxDecodeQueue: this.maxDecodeQueue,
			maxPendingFrames: this.maxPendingFrames,
			get forceSoftwareDecode() {
				return owner.forceSoftwareDecode || owner.softwareDecodeFallback;
			},
			onSoftwareDecodeFallback: this.rememberSoftwareDecodeFallback,
			onCancel(handler: () => void) {
				owner.cancellationHandlers.add(handler);
				return () => {
					owner.cancellationHandlers.delete(handler);
				};
			},
			get cancelled() {
				return owner.cancelled;
			},
			get decoder() {
				return owner.decoder;
			},
			set decoder(value) {
				owner.decoder = value;
			},
		};
		let nextFrame = startFrame;
		const emitGapsUntil = async (end: number) => {
			while (!this.cancelled && nextFrame < end) {
				if (
					!clipRegions ||
					findClipAtTimelineTime((nextFrame * 1000) / targetFrameRate, clipRegions)
				) {
					throw new Error(`Missing decoded sample frame at output frame ${nextFrame}`);
				}
				await onFrame(null, (nextFrame * 1_000_000) / targetFrameRate, 0, 0);
				nextFrame++;
			}
		};
		// Separate reads avoid decoding long discarded source ranges between cuts
		// and support reordered/duplicated footage without scanning the prefix.
		for (const segment of segments) {
			if (this.cancelled) break;
			await emitGapsUntil(segment.outputFrameStart!);
			await decodeVideoStream(
				context,
				targetFrameRate,
				undefined,
				undefined,
				async (frame, timestamp, source, cursor) => {
					if (this.cancelled) return;
					await onFrame(frame, timestamp, source, cursor);
					nextFrame++;
				},
				[segment],
				{
					// One source-frame pre-roll preserves nearest-frame resampling
					// when the requested first sample lies just after a keyframe.
					startSec: Math.max(0, segment.startSec - 1 / this.metadata!.frameRate),
					endSec: segment.endSec,
				},
			);
		}
		await emitGapsUntil(endFrame);
	}

	getEffectiveDuration(
		trimRegions?: TrimRegion[],
		speedRegions?: SpeedRegion[],
		clipRegions?: ClipRegion[],
	): number {
		if (!this.metadata) throw new Error("Must call loadMetadata() first");
		if (clipRegions)
			return getTimelineDurationMs(clipRegions, this.metadata.duration * 1000) / 1000;
		const trimSegments = computeVideoSegments(
			getEffectiveVideoStreamDurationSeconds({
				duration: this.metadata.duration,
				streamDuration: this.metadata.streamDuration,
			}),
			trimRegions,
		);
		const speedSegments = splitVideoSegmentsBySpeed(trimSegments, speedRegions);
		return speedSegments.reduce((sum, seg) => sum + (seg.endSec - seg.startSec) / seg.speed, 0);
	}

	cancel(): void {
		this.abortController.abort();
		for (const handler of this.cancellationHandlers) handler();
	}

	getDemuxer() {
		return this.demuxer;
	}

	private discardDemuxer() {
		const demuxer = this.demuxer;
		this.demuxer = null;
		try {
			demuxer?.destroy();
		} catch {
			// Preserve the original failure if the worker is already gone.
		}
	}

	destroy(): void {
		this.cancel();

		if (this.decoder) {
			try {
				if (this.decoder.state === "configured") this.decoder.close();
			} catch {
				/* ignore */
			}
			this.decoder = null;
		}

		this.discardDemuxer();

		for (const frame of this.pendingFrames) {
			try {
				frame.close();
			} catch {
				/* ignore */
			}
		}
		this.pendingFrames.length = 0;
	}
}
