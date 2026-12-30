import { AudioProcessor } from "@/lib/exporter/audioEncoder";
import { buildAudioRegionPlaybackSegments } from "../audio/audioRegionTiming";
import type { AgentAudioExport } from "../hooks/agentExport";
import { type AudioRegion, type ClipRegion, getTimelineDurationMs } from "../types";
import { streamExportBlobToTempFile } from "./exportPersistence";
import type { ExportRunnerInput } from "./exportRunnerSupport";

type Input = Pick<
	ExportRunnerInput,
	"timeline" | "audio" | "effectiveSpeedRegions" | "videoPath"
> & {
	session: ExportRunnerInput["exportSession"];
};

// A solo render must never decode the recording or companion audio. Feed only
// the selected overlays into the same chunked renderer as a full timeline mix.
class TimelineAudioProcessor extends AudioProcessor {
	async solo(regions: AudioRegion[], durationMs: number, clips: ClipRegion[]) {
		if (!regions.length) throw new Error("No matching imported audio on the timeline.");
		const regionEntries = [];
		for (const region of regions) {
			if (this.cancelled) throw new Error("Export cancelled");
			const buffer = await this.decodeAudioFromUrl(region.audioPath);
			if (!buffer) throw new Error("Could not decode the selected audio.");
			regionEntries.push({
				buffer,
				region,
				segments: buildAudioRegionPlaybackSegments(region, clips),
			});
			this.onProgress?.((0.2 * regionEntries.length) / regions.length);
		}
		return this.renderToWavBlobChunked({
			mainBufferEntry: null,
			companionEntries: [],
			regionEntries,
			slices: [],

			mutedSourceOutputRangesSec: [],
			outputDurationMs: durationMs,
			numChannels: 2,
		});
	}
}

export async function runAgentAudioExport(
	request: AgentAudioExport,
	{ session, timeline, audio, videoPath, effectiveSpeedRegions }: Input,
): Promise<string | undefined> {
	const { trackId, trackIndex, outputPath, format } = request;
	const runId = ++session.exportRunIdRef.current;
	const current = () => session.exportRunIdRef.current === runId;
	session.cancelledExportRunIdRef.current = null;
	const processor = new TimelineAudioProcessor();
	session.exporterRef.current = processor;
	session.setExportProgress(null);
	session.setExportError(null);
	session.setExportedFilePath(undefined);
	session.setIsExporting(true);
	processor.setOnProgress((progress) => {
		if (current())
			session.setExportProgress({
				currentFrame: 0,
				totalFrames: 0,
				percentage: 95 * progress,
				estimatedTimeRemaining: Infinity,
				phase: "extracting",
				audioProgress: progress,
			});
	});
	let tempPath: string | null = null;
	try {
		if (!videoPath || (format !== "wav" && format !== "m4a"))
			throw new Error("Invalid audio export.");
		const { audioRegions, clipRegions } = timeline;
		let wav: Blob;
		if (trackId !== undefined || trackIndex !== undefined) {
			if (trackId !== undefined && trackIndex !== undefined)
				throw new Error("Choose one imported track or region.");
			const selected = audioRegions.filter((region) =>
				trackId !== undefined
					? region.id === trackId
					: (region.trackIndex ?? 0) === trackIndex,
			);
			const durationMs = audioRegions.reduce(
				(end, region) => Math.max(end, region.endMs),
				getTimelineDurationMs(clipRegions, 0),
			);
			wav = await processor.solo(selected, durationMs, clipRegions);
		} else {
			wav = await processor.renderEditedAudioTrack(
				videoPath,
				timeline.trimRegions,
				effectiveSpeedRegions,
				audioRegions,
				audio.sourceAudioFallbackPaths,
				audio.sourceAudioFallbackStartDelayMsByPath,
				timeline.defaultSourceAudioTrackSettings,
				clipRegions,
				timeline.sourceAudioTrackSettingsByClip,
			);
		}
		if (!current()) return;
		tempPath = await streamExportBlobToTempFile(wav, "wav");
		if (!current()) return;
		if (!tempPath) throw new Error("Audio export stream unavailable.");
		session.markExportAsSaving();
		const result = await window.electronAPI.finalizeExportedVideo({
			tempPath,
			fileName: "Recordly." + format,
			outputPath,
		});
		if (!result.success || result.path !== outputPath) throw new Error("Failed to save audio.");
		tempPath = null;
		if (!current()) return;
		session.setExportedFilePath(outputPath);
		return outputPath;
	} catch (error) {
		if (current())
			session.setExportError(error instanceof Error ? error.message : "Audio export failed.");
	} finally {
		if (tempPath) await window.electronAPI.discardExportedTemp(tempPath).catch(() => undefined);
		if (current()) {
			session.exporterRef.current = null;
			session.setIsExporting(false);
		}
	}
}
