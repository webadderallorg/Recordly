import { SOURCE_AUDIO_NORMALIZE_GAIN } from "@/components/video-editor/audio/audioTypes";
import type {
	AudioRegion,
	ClipRegion,
	SourceAudioTrackSettings,
	SpeedRegion,
} from "@/components/video-editor/types";
import {
	getClipSourceEndMs,
	getClipSourceStartMs,
	getTimelineDurationMs,
} from "@/components/video-editor/types";
import { buildResolvedAudioPlan } from "@/lib/exporter/audioRoutingEngine";
import { estimateCompanionAudioStartDelaySeconds } from "@/lib/mediaTiming";
import { AudioMediaProcessor } from "./audioMediaProcessor";
import {
	AUDIO_BITRATE,
	ENCODE_BACKPRESSURE_LIMIT,
	getSourceTrackIdFromPath,
	MP4_AUDIO_CODEC,
	OFFLINE_AUDIO_SAMPLE_RATE,
	OFFLINE_CHUNK_DURATION_SEC,
	OFFLINE_ENCODE_CHUNK_FRAMES,
	type PreparedOfflineRender,
	resolveSourceTrackGain,
	type SourceTrackId,
	softLimitOfflineMixPeaksInPlace,
	type TimelineSlice,
	type TrimLikeRegion,
} from "./audioProcessorShared";
import { computeLoudnessGainDb, dbToLinear, LoudnessMeter, LoudnessNormalizer } from "./loudness";
import type { VideoMuxer } from "./muxer";

function getChannels(buffer: AudioBuffer): Float32Array[] {
	return Array.from({ length: buffer.numberOfChannels }, (_, channel) =>
		buffer.getChannelData(channel),
	);
}

export class OfflineAudioProcessor extends AudioMediaProcessor {
	private loudnessTargetLufs: number | null = null;

	protected async renderAndMuxOfflineAudio(
		videoUrl: string,
		trimRegions: TrimLikeRegion[],
		speedRegions: SpeedRegion[],
		audioRegions: AudioRegion[],
		sourceAudioFallbackPaths: string[],
		sourceAudioFallbackStartDelayMsByPath: Record<string, number> | undefined,
		sourceAudioTrackSettings: SourceAudioTrackSettings | undefined,
		clipRegions: ClipRegion[] | undefined,
		muxer: VideoMuxer,
		sourceAudioTrackSettingsByClip?: Record<string, SourceAudioTrackSettings>,
	): Promise<void> {
		const prepared = await this.prepareOfflineRender(
			videoUrl,
			trimRegions,
			speedRegions,
			audioRegions,
			sourceAudioFallbackPaths,
			sourceAudioFallbackStartDelayMsByPath,
			sourceAudioTrackSettings,
			clipRegions,
			sourceAudioTrackSettingsByClip,
		);
		if (this.cancelled) return;
		await this.renderAndEncodeChunked(prepared, muxer);
	}

	private async decodeRequiredAudio(path: string, track: string): Promise<AudioBuffer> {
		const buffer = await this.decodeAudioFromUrl(path);
		if (this.cancelled) throw new Error("Export cancelled");
		if (!buffer || buffer.length === 0) {
			const name = path.split(/[?#]/)[0].split(/[\\/]/).pop();
			throw new Error(
				`Could not decode the ${track} audio${name ? ` (${name})` : ""}. Check that the original file is available and playable.`,
			);
		}
		return buffer;
	}

	protected async prepareOfflineRender(
		videoUrl: string,
		trimRegions: TrimLikeRegion[],
		speedRegions: SpeedRegion[],
		audioRegions: AudioRegion[],
		sourceAudioFallbackPaths: string[],
		sourceAudioFallbackStartDelayMsByPath?: Record<string, number>,
		sourceAudioTrackSettings?: SourceAudioTrackSettings,
		clipRegions?: ClipRegion[],
		sourceAudioTrackSettingsByClip?: Record<string, SourceAudioTrackSettings>,
	): Promise<PreparedOfflineRender> {
		if (this.cancelled) throw new Error("Export cancelled");
		this.onProgress?.(0);

		const sourceGains = {
			mic: resolveSourceTrackGain(sourceAudioTrackSettings, "mic"),
			system: resolveSourceTrackGain(sourceAudioTrackSettings, "system"),
			mixed: resolveSourceTrackGain(sourceAudioTrackSettings, "mixed"),
		};
		const resolvedPlan = buildResolvedAudioPlan({
			videoResource: videoUrl,
			sourceAudioFallbackPaths,
			audioRegions,
			sourceTrackGainById: sourceGains,
		});

		// A microphone sidecar makes the embedded recording the system track.
		// Saved settings may retain both keys after track metadata changes.
		const embeddedTrackId = resolvedPlan.pathsByTrack.mic ? "system" : "mixed";
		const clipGains = sourceAudioTrackSettingsByClip
			? clipRegions?.map((clip) =>
					this.resolveClipSourceGains(
						clip.id,
						sourceAudioTrackSettings,
						sourceAudioTrackSettingsByClip,
						embeddedTrackId,
					),
				)
			: undefined;
		const isAudible = (track: SourceTrackId) =>
			clipRegions
				? clipRegions.some(
						(clip, index) =>
							!clip.muted && (clipGains?.[index][track] ?? sourceGains[track]) > 0,
					)
				: sourceGains[track] > 0;

		// Decode embedded source audio separately from companion sidecars.
		const embeddedRequired = this.hasEmbeddedAudio || resolvedPlan.hasEmbeddedSourceAudio;
		let mainBuffer: AudioBuffer | null = null;
		const useEmbedded = resolvedPlan.includeEmbeddedInExport && isAudible(embeddedTrackId);
		if (useEmbedded) {
			if (embeddedRequired) {
				mainBuffer = await this.decodeRequiredAudio(videoUrl, "embedded recording");
			} else if (this.hasEmbeddedAudio === undefined) {
				// Older callers have no stream metadata. Probe for optional embedded audio.
				mainBuffer = await this.decodeAudioFromUrl(videoUrl);
			}
		}
		const mainBufferGain = sourceGains[embeddedTrackId];
		const mainBufferEntry = mainBuffer ? { buffer: mainBuffer, gain: mainBufferGain } : null;
		if (this.cancelled) throw new Error("Export cancelled");

		if (
			!mainBuffer &&
			useEmbedded &&
			!resolvedPlan.playbackPaths.length &&
			audioRegions.length === 0
		) {
			throw new Error(
				"Could not decode the recording audio. Check that the original file is available and playable.",
			);
		}

		// Decode companion / sidecar audio files
		const companionEntries: Array<{
			buffer: AudioBuffer;
			startDelaySec: number;
			gain: number;
			trackId: ReturnType<typeof getSourceTrackIdFromPath>;
		}> = [];
		const sourceDurationSec =
			mainBuffer?.duration ?? (await this.getMediaDurationSec(videoUrl));
		for (const audioPath of resolvedPlan.playbackPaths) {
			if (this.cancelled) throw new Error("Export cancelled");
			const trackId = getSourceTrackIdFromPath(audioPath);
			if (!isAudible(trackId)) continue;
			const buffer = await this.decodeRequiredAudio(
				audioPath,
				trackId === "mic" ? "microphone" : trackId,
			);
			companionEntries.push({
				buffer,
				trackId,
				gain: sourceGains[trackId],
				startDelaySec: estimateCompanionAudioStartDelaySeconds(
					sourceDurationSec,
					buffer.duration,
					sourceAudioFallbackStartDelayMsByPath?.[audioPath],
					trackId,
				),
			});
		}
		if (this.cancelled) throw new Error("Export cancelled");

		// Decode audio region overlay files
		const regionEntries: Array<{ buffer: AudioBuffer; region: AudioRegion }> = [];
		for (const region of audioRegions) {
			if (this.cancelled) throw new Error("Export cancelled");
			if (region.volume === 0) continue;
			const buffer = await this.decodeRequiredAudio(region.audioPath, "timeline");
			regionEntries.push({ buffer, region });
		}

		this.onProgress?.(0.2);

		const primaryBuffer = mainBufferEntry?.buffer ?? companionEntries[0]?.buffer ?? null;
		const sourceDurationMs = sourceDurationSec * 1000;

		// Build timeline slices (non-trimmed segments with speed info)
		const slices: TimelineSlice[] = clipRegions
			? clipRegions.map((clip, index) => ({
					sourceStartMs: getClipSourceStartMs(clip),
					sourceEndMs: getClipSourceEndMs(clip),
					speed: clip.speed,
					outputStartMs: clip.startMs,
					...(clipGains ? { sourceGains: clipGains[index] } : {}),
				}))
			: this.buildTimelineSlices(sourceDurationMs, trimRegions, speedRegions);

		let outputDurationMs = 0;
		for (const slice of slices) {
			outputDurationMs += (slice.sourceEndMs - slice.sourceStartMs) / slice.speed;
		}
		if (clipRegions) outputDurationMs = getTimelineDurationMs(clipRegions, sourceDurationMs);

		// Muted regions still define timeline duration even without a decoded buffer.
		for (const region of audioRegions) {
			const regionEndOutput = clipRegions
				? region.endMs
				: this.sourceTimeToOutputTime(region.endMs, slices);
			outputDurationMs = Math.max(outputDurationMs, regionEndOutput);
		}

		const numChannels = Math.min(primaryBuffer?.numberOfChannels ?? 2, 2);
		const mutedSourceOutputRangesSec = (clipRegions ?? [])
			.filter(
				(clip) =>
					Boolean(clip.muted) &&
					Number.isFinite(clip.startMs) &&
					Number.isFinite(clip.endMs) &&
					clip.endMs > clip.startMs,
			)
			.map((clip) => ({
				startSec: Math.max(0, clip.startMs / 1000),
				endSec: Math.max(0, clip.endMs / 1000),
			}));

		return {
			usesClipTimeline: clipRegions !== undefined,
			mainBufferEntry,
			companionEntries,
			regionEntries,
			mutedSourceOutputRangesSec,
			slices,
			outputDurationMs,
			numChannels,
		};
	}

	private resolveClipSourceGains(
		clipId: string,
		defaults: SourceAudioTrackSettings | undefined,
		settingsByClip: Record<string, SourceAudioTrackSettings>,
		embeddedTrackId: "mixed" | "system",
	): NonNullable<TimelineSlice["sourceGains"]> {
		const settings = { ...defaults, ...settingsByClip[clipId] };
		return {
			mic: resolveSourceTrackGain(settings, "mic"),
			system: resolveSourceTrackGain(settings, "system"),
			mixed: resolveSourceTrackGain(settings, "mixed"),
			embedded: resolveSourceTrackGain(settings, embeddedTrackId),
		};
	}

	// Render timeline in chunks and encode each chunk to the muxer immediately.
	// Memory is bounded to ~OFFLINE_CHUNK_DURATION_SEC of PCM per chunk
	// instead of holding the entire output buffer in memory.
	protected async renderAndEncodeChunked(
		prepared: PreparedOfflineRender,
		muxer: VideoMuxer,
	): Promise<void> {
		const { numChannels } = prepared;
		const totalOutputSec = Math.max(prepared.outputDurationMs / 1000, 0.01);

		let encodeError: Error | null = null;
		let muxError: Error | null = null;
		let pendingMuxing = Promise.resolve();
		let wroteFirstChunk = false;

		const encodeConfig: AudioEncoderConfig = {
			codec: MP4_AUDIO_CODEC,
			sampleRate: OFFLINE_AUDIO_SAMPLE_RATE,
			numberOfChannels: numChannels,
			bitrate: AUDIO_BITRATE,
		};

		const supported = await AudioEncoder.isConfigSupported(encodeConfig);
		if (!supported.supported) {
			throw new Error("AAC encoding is unavailable for the edited audio track.");
		}

		const encoder = new AudioEncoder({
			output: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => {
				pendingMuxing = pendingMuxing
					.then(async () => {
						if (this.cancelled) return;
						await muxer.addAudioChunk(chunk, !wroteFirstChunk ? meta : undefined);
						wroteFirstChunk = true;
					})
					.catch((error) => {
						muxError = error instanceof Error ? error : new Error(String(error));
					});
			},
			error: (error: DOMException) => {
				encodeError = new Error(`Audio encode error: ${error.message}`);
			},
		});
		encoder.configure(encodeConfig);

		try {
			await this.renderChunked(
				prepared,
				totalOutputSec,
				async (rendered, outputOffsetSec) => {
					if (encodeError) throw encodeError;
					if (muxError) throw muxError;
					await this.feedBufferToEncoder(encoder, rendered, outputOffsetSec);
				},
			);

			if (encodeError) throw encodeError;
			if (muxError) throw muxError;

			if (encoder.state === "configured") {
				await encoder.flush();
			}

			await pendingMuxing;

			if (encodeError) throw encodeError;
			if (muxError) throw muxError;
			if (!this.cancelled && !wroteFirstChunk)
				throw new Error("The audio encoder produced no packets.");
		} finally {
			if (encoder.state === "configured") {
				encoder.close();
			}
		}
	}

	// Render timeline to a WAV blob for the native/FFmpeg export path.
	// Processes in chunks to avoid holding the entire output in memory.
	protected async renderToWavBlobChunked(prepared: PreparedOfflineRender): Promise<Blob> {
		const totalOutputSec = Math.max(prepared.outputDurationMs / 1000, 0.01);
		const totalFrames = Math.ceil(totalOutputSec * OFFLINE_AUDIO_SAMPLE_RATE);
		const numChannels = prepared.numChannels;

		const header = this.createWavHeader(OFFLINE_AUDIO_SAMPLE_RATE, numChannels, totalFrames);
		const pcmParts: ArrayBuffer[] = [header];

		await this.renderChunked(prepared, totalOutputSec, async (rendered) => {
			pcmParts.push(...this.audioBufferToPcmParts(rendered));
		});
		if (this.cancelled) throw new Error("Export cancelled");

		return new Blob(pcmParts, { type: "audio/wav" });
	}

	/** Target integrated loudness for offline renders, or null to keep mix levels. */
	setLoudnessTarget(targetLufs: number | null | undefined): void {
		this.loudnessTargetLufs =
			typeof targetLufs === "number" && Number.isFinite(targetLufs) ? targetLufs : null;
	}

	protected hasLoudnessTarget(): boolean {
		return this.loudnessTargetLufs !== null;
	}

	// Shared chunked rendering loop. Processes the timeline in
	// OFFLINE_CHUNK_DURATION_SEC segments, calling onChunk for each rendered buffer.
	// Loudness normalization needs the whole mix, so it measures in a first pass
	// and renders again with the gain and limiter applied.
	protected async renderChunked(
		prepared: PreparedOfflineRender,
		totalOutputSec: number,
		onChunk: (
			rendered: AudioBuffer,
			outputOffsetSec: number,
			chunkIndex: number,
		) => Promise<void>,
	): Promise<void> {
		let normalizer: LoudnessNormalizer | null = null;
		const prefixes: Float32Array[][] = [];

		let progressStart = 0.3;
		if (this.loudnessTargetLufs !== null) {
			const meter = new LoudnessMeter(OFFLINE_AUDIO_SAMPLE_RATE, prepared.numChannels);
			await this.forEachRenderedChunk(
				prepared,
				totalOutputSec,
				0.3,
				0.6,
				async (rendered, _offset, index) => {
					softLimitOfflineMixPeaksInPlace(rendered);
					const channels = getChannels(rendered);
					meter.addPlanar(channels);
					// The measurement pass already renders the next chunk. Save a few milliseconds
					// so the limiter can see peaks across cuts before emitting the previous chunk.
					if (index > 0)
						prefixes[index] = channels.map((channel) =>
							channel.slice(
								0,
								LoudnessNormalizer.lookaheadFrames(OFFLINE_AUDIO_SAMPLE_RATE),
							),
						);
				},
			);
			if (this.cancelled) return;
			const measuredLufs = meter.getIntegratedLoudness();
			const gainDb = computeLoudnessGainDb(measuredLufs, this.loudnessTargetLufs);
			console.info("[AudioProcessor] Loudness normalization", {
				measuredLufs,
				targetLufs: this.loudnessTargetLufs,
				gainDb,
			});
			// Too short or silent to measure (-Infinity): leave the mix untouched.
			if (Number.isFinite(measuredLufs)) {
				normalizer = new LoudnessNormalizer(OFFLINE_AUDIO_SAMPLE_RATE, dbToLinear(gainDb));
			}
			progressStart = 0.6;
		}

		await this.forEachRenderedChunk(
			prepared,
			totalOutputSec,
			progressStart,
			1,
			async (rendered, outputOffsetSec, chunkIndex) => {
				const channels = getChannels(rendered);
				if (normalizer || this.loudnessTargetLufs === null) {
					softLimitOfflineMixPeaksInPlace(rendered);
				} else {
					// An unmeasurable mix only needs encoder-safe samples. Preserve valid peaks.
					for (const channel of channels) {
						for (let i = 0; i < channel.length; i++) {
							const sample = channel[i];
							if (!Number.isFinite(sample)) channel[i] = 0;
							else if (Math.abs(sample) > 1) channel[i] = Math.sign(sample);
						}
					}
				}
				if (normalizer) {
					await normalizer.processInBatches(
						channels,
						prefixes[chunkIndex + 1],
						() => this.cancelled,
					);
					if (this.cancelled) return;
				}
				await onChunk(rendered, outputOffsetSec, chunkIndex);
			},
		);
	}

	private async forEachRenderedChunk(
		prepared: PreparedOfflineRender,
		totalOutputSec: number,
		progressStart: number,
		progressEnd: number,
		onChunk: (
			rendered: AudioBuffer,
			outputOffsetSec: number,
			chunkIndex: number,
		) => Promise<void>,
	): Promise<void> {
		let outputOffsetSec = 0;
		const chunkCount = Math.ceil(totalOutputSec / OFFLINE_CHUNK_DURATION_SEC);

		for (let i = 0; i < chunkCount && !this.cancelled; i++) {
			const chunkSec = Math.min(OFFLINE_CHUNK_DURATION_SEC, totalOutputSec - outputOffsetSec);
			const rendered = await this.renderTimelineChunk(prepared, outputOffsetSec, chunkSec);
			if (this.cancelled) break;
			await onChunk(rendered, outputOffsetSec, i);
			if (this.cancelled) break;

			outputOffsetSec += chunkSec;
			this.onProgress?.(
				progressStart + (outputOffsetSec / totalOutputSec) * (progressEnd - progressStart),
			);
		}
	}

	private renderTimelineChunk(
		prepared: PreparedOfflineRender,
		outputOffsetSec: number,
		chunkSec: number,
	): Promise<AudioBuffer> {
		const { slices, numChannels } = prepared;
		const chunkFrames = Math.ceil(chunkSec * OFFLINE_AUDIO_SAMPLE_RATE);
		const offlineCtx = new OfflineAudioContext(
			numChannels,
			chunkFrames,
			OFFLINE_AUDIO_SAMPLE_RATE,
		);

		// Schedule main audio
		if (prepared.mainBufferEntry) {
			this.scheduleBufferThroughTimeline(
				offlineCtx,
				prepared.mainBufferEntry.buffer,
				slices,
				0,
				prepared.mainBufferEntry.gain,
				outputOffsetSec,
				chunkSec,
				prepared.mutedSourceOutputRangesSec,
				"embedded",
			);
		}

		// Schedule companion/sidecar audio
		for (const entry of prepared.companionEntries) {
			this.scheduleBufferThroughTimeline(
				offlineCtx,
				entry.buffer,
				slices,
				entry.startDelaySec,
				entry.gain,
				outputOffsetSec,
				chunkSec,
				prepared.mutedSourceOutputRangesSec,
				entry.trackId,
			);
		}

		// Schedule audio region overlays
		for (const { buffer, region } of prepared.regionEntries) {
			this.scheduleRegionForChunk(
				offlineCtx,
				buffer,
				region,
				slices,
				outputOffsetSec,
				chunkSec,
				prepared.usesClipTimeline,
			);
		}

		return offlineCtx.startRendering();
	}

	// Schedule an audio region overlay clipped to a specific chunk window.
	protected scheduleRegionForChunk(
		ctx: OfflineAudioContext,
		buffer: AudioBuffer,
		region: AudioRegion,
		slices: TimelineSlice[],
		chunkOutputStartSec: number,
		chunkDurationSec: number,
		usesClipTimeline = false,
	): void {
		const outputStartMs = usesClipTimeline
			? region.startMs
			: this.sourceTimeToOutputTime(region.startMs, slices);
		const outputEndMs = usesClipTimeline
			? region.endMs
			: this.sourceTimeToOutputTime(region.endMs, slices);

		let localStartSec = outputStartMs / 1000 - chunkOutputStartSec;
		let localEndSec = outputEndMs / 1000 - chunkOutputStartSec;

		// Skip if region doesn't overlap with this chunk
		if (localEndSec <= 0 || localStartSec >= chunkDurationSec) return;

		// Clip to chunk bounds
		let bufferOffsetSec = Math.max(0, region.sourceStartMs ?? 0) / 1000;
		if (localStartSec < 0) {
			bufferOffsetSec += -localStartSec;
			localStartSec = 0;
		}
		if (localEndSec > chunkDurationSec) {
			localEndSec = chunkDurationSec;
		}

		const duration = Math.min(localEndSec - localStartSec, buffer.duration - bufferOffsetSec);
		if (duration <= 0.001) return;

		const gainNode = ctx.createGain();
		const normalizeGain = region.normalize ? SOURCE_AUDIO_NORMALIZE_GAIN : 1;
		gainNode.gain.value = Math.max(0, Math.min(1, region.volume * normalizeGain));
		gainNode.connect(ctx.destination);

		const source = ctx.createBufferSource();
		source.buffer = buffer;
		source.connect(gainNode);
		source.start(localStartSec, bufferOffsetSec, duration);
	}

	// Feed a rendered AudioBuffer chunk to an AudioEncoder with a timestamp offset.
	protected async feedBufferToEncoder(
		encoder: AudioEncoder,
		buffer: AudioBuffer,
		timestampOffsetSec: number,
	): Promise<void> {
		const sampleRate = buffer.sampleRate;
		const numChannels = buffer.numberOfChannels;
		const totalFrames = buffer.length;

		for (
			let offset = 0;
			offset < totalFrames && !this.cancelled;
			offset += OFFLINE_ENCODE_CHUNK_FRAMES
		) {
			const frameCount = Math.min(OFFLINE_ENCODE_CHUNK_FRAMES, totalFrames - offset);

			const planarData = new Float32Array(frameCount * numChannels);
			for (let ch = 0; ch < numChannels; ch++) {
				const channelData = buffer.getChannelData(ch);
				planarData.set(channelData.subarray(offset, offset + frameCount), ch * frameCount);
			}

			const audioData = new AudioData({
				format: "f32-planar",
				sampleRate,
				numberOfFrames: frameCount,
				numberOfChannels: numChannels,
				timestamp: Math.round((offset / sampleRate + timestampOffsetSec) * 1_000_000),
				data: planarData,
			});

			encoder.encode(audioData);
			audioData.close();

			while (encoder.encodeQueueSize >= ENCODE_BACKPRESSURE_LIMIT && !this.cancelled) {
				await new Promise((r) => setTimeout(r, 1));
			}
		}
	}

	// Decode audio from a URL using streaming WebCodecs decode with bulk fallback.
	// Streaming decode avoids holding the full compressed file in memory alongside
	// the decoded AudioBuffer, reducing peak memory for large recordings.
}
