import type { WebDemuxer } from "web-demuxer";
import { streamExportBlobToTempFile } from "@/components/video-editor/export/exportPersistence";
import type {
	AudioRegion,
	ClipRegion,
	SourceAudioTrackSettings,
	SpeedRegion,
} from "@/components/video-editor/types";
import {
	hasClipSourceAudioOverrides,
	hasNonDefaultSourceTrackSettings,
	MIN_SPEED_REGION_DELTA_MS,
	MP4_AUDIO_CODEC,
	resolveAudioTimestampOffsetUs,
	type TrimLikeRegion,
} from "./audioProcessorShared";
import { AudioTranscodeProcessor } from "./audioTranscodeProcessor";
import { requiresClipTimelineRendering } from "./clipTimeline";
import type { VideoMuxer } from "./muxer";
import { resolveSourceTrackRoutingPolicy } from "./sourceTrackRoutingPolicy";

export {
	getSourceTrackIdFromPath,
	hasNonDefaultSourceTrackSettings,
	isAacAudioEncodingSupported,
	resolveAudioTimestampOffsetUs,
	softLimitOfflineMixPeaksInPlace,
} from "./audioProcessorShared";

export type RenderedEditedAudio = {
	editedAudioData?: ArrayBuffer;
	editedAudioPath?: string;
	editedAudioMimeType: string | null;
};

export class AudioProcessor extends AudioTranscodeProcessor {
	private readonly editedAudioTempPaths = new Set<string>();

	/** Stream long mixes without copying the entire track through IPC. */
	async prepareEditedAudioForMux(audioBlob: Blob): Promise<RenderedEditedAudio> {
		const editedAudioMimeType = audioBlob.type || null;
		const editedAudioPath = await streamExportBlobToTempFile(
			audioBlob,
			/wav/i.test(editedAudioMimeType ?? "wav") ? "wav" : "m4a",
		).catch((error) => {
			console.warn(
				"[VideoExporter] Streaming edited audio failed; sending it in memory",
				error,
			);
			return null;
		});
		if (this.cancelled) {
			if (editedAudioPath) this.discardEditedAudio(editedAudioPath);
			throw new Error("Export cancelled");
		}
		if (editedAudioPath) {
			this.editedAudioTempPaths.add(editedAudioPath);
			return { editedAudioPath, editedAudioMimeType };
		}
		return { editedAudioData: await audioBlob.arrayBuffer(), editedAudioMimeType };
	}

	override cancel(): void {
		super.cancel();
		for (const tempPath of this.editedAudioTempPaths) this.discardEditedAudio(tempPath);
		this.editedAudioTempPaths.clear();
	}

	private discardEditedAudio(tempPath: string): void {
		// Main also removes files it muxed. Discard covers exits before the handoff.
		void window.electronAPI?.discardExportedTemp?.(tempPath).catch(() => undefined);
	}

	private isPassthroughAudioCodec(codec: string | undefined): boolean {
		if (!codec) {
			return false;
		}

		const normalizedCodec = codec.toLowerCase();
		return (
			normalizedCodec === MP4_AUDIO_CODEC ||
			normalizedCodec === "aac" ||
			normalizedCodec.startsWith("mp4a.40.2")
		);
	}

	protected async passthroughAudioStream(
		audioStream: ReadableStream<EncodedAudioChunk>,
		audioConfig: AudioDecoderConfig,
		muxer: VideoMuxer,
	): Promise<boolean> {
		if (!this.isPassthroughAudioCodec(audioConfig.codec)) {
			return false;
		}

		let reader: ReadableStreamDefaultReader<EncodedAudioChunk> | null = null;
		let wroteAudio = false;
		let passthroughTimestampOffsetUs: number | null = null;

		try {
			reader = audioStream.getReader();
			while (!this.cancelled) {
				const { done, value: chunk } = await reader.read();
				if (done || !chunk) break;

				if (passthroughTimestampOffsetUs === null) {
					passthroughTimestampOffsetUs = resolveAudioTimestampOffsetUs(chunk.timestamp);
				}

				const normalizedTimestamp = Math.max(
					0,
					chunk.timestamp - passthroughTimestampOffsetUs,
				);
				const outputChunk =
					passthroughTimestampOffsetUs === 0
						? chunk
						: this.cloneEncodedAudioChunkWithTimestamp(chunk, normalizedTimestamp);

				await muxer.addAudioChunk(
					outputChunk,
					wroteAudio
						? undefined
						: {
								decoderConfig: audioConfig,
							},
				);
				wroteAudio = true;
			}
		} finally {
			if (reader) {
				try {
					await reader.cancel();
				} catch {
					// reader already closed
				}
			}
		}

		return wroteAudio;
	}

	/**
	 * Audio export has two modes:
	 * 1) no speed regions -> fast WebCodecs trim-only pipeline
	 * 2) speed regions present -> pitch-preserving rendered timeline pipeline
	 */
	setOnProgress(callback: (progress: number) => void) {
		this.onProgress = callback;
	}

	async process(
		demuxer: WebDemuxer | null,
		muxer: VideoMuxer,
		videoUrl: string,
		trimRegions?: TrimLikeRegion[],
		speedRegions?: SpeedRegion[],
		readEndSec?: number,
		audioRegions?: AudioRegion[],
		sourceAudioFallbackPaths?: string[],
		sourceAudioFallbackStartDelayMsByPath?: Record<string, number>,
		sourceAudioTrackSettings?: SourceAudioTrackSettings,
		clipRegions?: ClipRegion[],
		sourceAudioTrackSettingsByClip?: Record<string, SourceAudioTrackSettings>,
	): Promise<void> {
		const sortedTrims = trimRegions
			? [...trimRegions].sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedSpeedRegions = speedRegions
			? [...speedRegions]
					.filter((region) => region.endMs - region.startMs > MIN_SPEED_REGION_DELTA_MS)
					.sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedAudioRegions = audioRegions
			? [...audioRegions].sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedSourceAudioFallbackPaths = sourceAudioFallbackPaths
			? sourceAudioFallbackPaths.filter(
					(audioPath) => typeof audioPath === "string" && audioPath.trim().length > 0,
				)
			: [];
		const routingPolicy = resolveSourceTrackRoutingPolicy(
			videoUrl,
			sortedSourceAudioFallbackPaths,
		);
		const requiresLegacyMacMicSidecarMix =
			routingPolicy.includeEmbeddedInExport &&
			!routingPolicy.hasEmbeddedSourceAudio &&
			routingPolicy.playbackPaths.length === 1 &&
			routingPolicy.playbackPaths[0]?.toLowerCase().endsWith(".mic.m4a") === true;
		const hasTimedCompanionAudio = routingPolicy.playbackPaths.some(
			(audioPath) => (sourceAudioFallbackStartDelayMsByPath?.[audioPath] ?? 0) > 0,
		);
		const needsSourceAudioMixing =
			routingPolicy.playbackPaths.length > 1 ||
			(routingPolicy.hasEmbeddedSourceAudio && routingPolicy.playbackPaths.length > 0) ||
			requiresLegacyMacMicSidecarMix ||
			hasTimedCompanionAudio;

		// When speed edits, audio regions, multiple audio sources, or loudness normalization
		// need the full mix, use the offline AudioContext pipeline.
		if (
			this.hasLoudnessTarget() ||
			requiresClipTimelineRendering(clipRegions) ||
			sortedSpeedRegions.length > 0 ||
			sortedAudioRegions.length > 0 ||
			needsSourceAudioMixing ||
			hasNonDefaultSourceTrackSettings(sourceAudioTrackSettings) ||
			hasClipSourceAudioOverrides(clipRegions, sourceAudioTrackSettingsByClip) ||
			(clipRegions ?? []).some((clip) => Boolean(clip.muted))
		) {
			await this.renderAndMuxOfflineAudio(
				videoUrl,
				sortedTrims,
				sortedSpeedRegions,
				sortedAudioRegions,
				sortedSourceAudioFallbackPaths,
				sourceAudioFallbackStartDelayMsByPath,
				sourceAudioTrackSettings,
				clipRegions,
				muxer,
				sourceAudioTrackSettingsByClip,
			);
			return;
		}

		// Single sidecar audio with no speed/audio edits: demux directly (skips slow real-time rendering).
		if (!routingPolicy.hasEmbeddedSourceAudio && routingPolicy.playbackPaths.length === 1) {
			const sidecarDemuxer = await this.loadAudioFileDemuxer(routingPolicy.playbackPaths[0]);
			if (sidecarDemuxer) {
				try {
					if (await this.processTrimOnlyAudio(sidecarDemuxer, muxer, sortedTrims)) {
						return;
					}
				} finally {
					try {
						sidecarDemuxer.destroy();
					} catch {
						/* cleanup */
					}
				}
			}
			if (this.cancelled) return;
			console.warn(
				"[AudioProcessor] Could not read a supported sidecar audio track; trying offline rendering",
			);
			await this.renderAndMuxOfflineAudio(
				videoUrl,
				sortedTrims,
				[],
				[],
				routingPolicy.playbackPaths,
				sourceAudioFallbackStartDelayMsByPath,
				sourceAudioTrackSettings,
				clipRegions,
				muxer,
				sourceAudioTrackSettingsByClip,
			);
			return;
		}

		// No speed edits or audio regions: keep the original demux/decode/encode path with trim timestamp remap.
		if (!demuxer) {
			console.warn("[AudioProcessor] No demuxer available, skipping audio");
			return;
		}

		if (sortedTrims.length === 0) {
			let audioConfig: AudioDecoderConfig | undefined;
			try {
				audioConfig = (await demuxer.getDecoderConfig("audio")) as AudioDecoderConfig;
			} catch {
				// Let the transcode or offline decoder recover audio without this config.
			}

			if (audioConfig && this.isPassthroughAudioCodec(audioConfig.codec)) {
				const audioStream =
					typeof readEndSec === "number"
						? demuxer.read("audio", 0, readEndSec)
						: demuxer.read("audio");

				const copiedSourceAudio = await this.passthroughAudioStream(
					audioStream as ReadableStream<EncodedAudioChunk>,
					audioConfig,
					muxer,
				);

				if (copiedSourceAudio) return;
			}
		}

		if (this.cancelled) return;
		const transcodedAudio = await this.processTrimOnlyAudio(
			demuxer,
			muxer,
			sortedTrims,
			readEndSec,
		);
		if (transcodedAudio || this.cancelled) return;

		// Only add a replacement when the fast path wrote no audio. A failed
		// decode or mux may have written chunks and must propagate its error.
		console.warn("[AudioProcessor] Fast demux produced no audio; trying offline rendering");
		await this.renderAndMuxOfflineAudio(
			videoUrl,
			sortedTrims,
			sortedSpeedRegions,
			sortedAudioRegions,
			sortedSourceAudioFallbackPaths,
			sourceAudioFallbackStartDelayMsByPath,
			sourceAudioTrackSettings,
			clipRegions,
			muxer,
			sourceAudioTrackSettingsByClip,
		);
	}

	async renderEditedAudioTrack(
		videoUrl: string,
		trimRegions?: TrimLikeRegion[],
		speedRegions?: SpeedRegion[],
		audioRegions?: AudioRegion[],
		sourceAudioFallbackPaths?: string[],
		sourceAudioFallbackStartDelayMsByPath?: Record<string, number>,
		sourceAudioTrackSettings?: SourceAudioTrackSettings,
		clipRegions?: ClipRegion[],
		sourceAudioTrackSettingsByClip?: Record<string, SourceAudioTrackSettings>,
	): Promise<Blob> {
		const sortedTrims = trimRegions
			? [...trimRegions].sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedSpeedRegions = speedRegions
			? [...speedRegions]
					.filter((region) => region.endMs - region.startMs > MIN_SPEED_REGION_DELTA_MS)
					.sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedAudioRegions = audioRegions
			? [...audioRegions].sort((a, b) => a.startMs - b.startMs)
			: [];
		const sortedSourceAudioFallbackPaths = sourceAudioFallbackPaths
			? sourceAudioFallbackPaths.filter(
					(audioPath) => typeof audioPath === "string" && audioPath.trim().length > 0,
				)
			: [];

		const prepared = await this.prepareOfflineRender(
			videoUrl,
			sortedTrims,
			sortedSpeedRegions,
			sortedAudioRegions,
			sortedSourceAudioFallbackPaths,
			sourceAudioFallbackStartDelayMsByPath,
			sourceAudioTrackSettings,
			clipRegions,
			sourceAudioTrackSettingsByClip,
		);
		return this.renderToWavBlobChunked(prepared);
	}

	// Legacy trim-only path used when no speed regions are configured.
}
