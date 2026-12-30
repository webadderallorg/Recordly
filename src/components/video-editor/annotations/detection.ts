import {
	type ClipRegion,
	type CropRegion,
	getClipFreezeTimelineSpans,
	getClipPlaybackSections,
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
} from "../types";
import { type DetectionFrame, matchDetections } from "./matching";
import {
	type MaskGroup,
	maskElapsed,
	maskSourceTime,
	maskTimingSections,
	relativeMaskSections,
	trackedMask,
} from "./tracking";

type ScanRequest = Parameters<Window["electronAPI"]["scanMaskRegions"]>[0];
export type DetectionMode = ScanRequest["modes"][number];
export type MaskMatch = ReturnType<typeof trackedMask> & {
	kind: "text" | "faces";
	startMs: number;
	endMs: number;
	endExclusive?: boolean;
	previewMs: number;
	/** Shared by all matches from the same scan, in timeline time. */
	timelineHolds?: MaskGroup["holds"];
	box: CropRegion;
};

function lowerBound(frames: DetectionFrame[], timeMs: number) {
	let lo = 0,
		hi = frames.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (frames[mid].timeMs < timeMs) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

// A terminal hold displays a frame at the moving footage's exclusive out-point.
// Include that timestamp in the half-open scan range.
function detectionEndMs(clip: ClipRegion) {
	const holds = getClipFreezeTimelineSpans(clip);
	const last = holds[holds.length - 1];
	return Math.max(getClipSourceEndMs(clip), last ? last.sourceMs + 1 : 0);
}

// Project half-open detection boundaries through the fitted playback sections.
// A source interval skipped between rounded holds has no displayed duration.
function detectionTimeline(clip: ClipRegion) {
	if (!clip.freezeFrames?.length)
		return (sourceMs: number) => projectClipSourceTime(sourceMs, clip);
	const sections = getClipPlaybackSections([clip]);
	return (sourceMs: number) => {
		for (const section of sections) {
			const delta = sourceMs - getClipSourceStartMs(section);
			if (delta <= 0) return section.startMs;
			if (section.speed > 0) {
				const time = section.startMs + delta / section.speed;
				if (time < section.endMs) return time;
			}
		}
		return clip.endMs;
	};
}

// Match separately at cuts so a target never jumps across unrelated footage.
// Reused footage shares scan results but gets its own timeline timing.
export function timelineMatches(frames: DetectionFrame[], clips: readonly ClipRegion[]) {
	const matches: MaskMatch[] = [];
	const timelineHolds = clips.flatMap(maskTimingSections).sort((a, b) => a.startMs - b.startMs);
	for (const clip of clips) {
		const from = getClipSourceStartMs(clip),
			to = detectionEndMs(clip);
		const first = lowerBound(frames, from),
			last = lowerBound(frames, to);
		const visible = frames.slice(first, last);
		if (!visible.length) continue;
		const time = detectionTimeline(clip);
		const holdStarts = new Set(getClipFreezeTimelineSpans(clip).map((span) => span.startMs));
		for (const run of matchDetections(visible, to)) {
			const startMs = Math.max(
				clip.startMs,
				Math.floor(time(run.startMs === visible[0].timeMs ? from : run.startMs)),
			);
			const endMs = Math.min(clip.endMs, Math.ceil(time(run.endMs)));
			if (endMs <= startMs) continue;
			const sample = run.samples[Math.floor(run.samples.length / 2)];
			const { x, y, width, height, timeMs } = sample;
			const box = { x, y, width, height };
			const motion = trackedMask(box, run.samples, from, clip.speed);
			motion.maskTrack.offsetMs = maskSourceTime(clip, startMs) - from;
			matches.push({
				...(timelineHolds.length && { timelineHolds }),
				...(holdStarts.has(endMs) && { endExclusive: true }),
				kind: run.kind,
				previewMs: timeMs,
				box,
				startMs,
				endMs,
				...motion,
			});
		}
	}
	return matches.sort((a, b) => a.startMs - b.startMs || a.previewMs - b.previewMs);
}

export type ScanProgress = { percent: number; remainingSeconds?: number };

const sampleMs = 100;
const batchMs = 5000;

function scanBoundaries(durationMs: number, clips: readonly ClipRegion[]) {
	const boundaries = new Set<number>();
	for (let time = batchMs; time < durationMs; time += batchMs) boundaries.add(time);
	for (const clip of clips) {
		const from = Math.max(0, getClipSourceStartMs(clip));
		const to = Math.min(durationMs, detectionEndMs(clip));
		// A held frame may fall between regular samples. Resume the grid immediately after it.
		for (const { sourceMs } of getClipFreezeTimelineSpans(clip)) {
			if (sourceMs < from || sourceMs >= to || sourceMs % sampleMs === 0) continue;
			boundaries.add(sourceMs);
			const resume = Math.ceil(sourceMs / sampleMs) * sampleMs;
			if (resume < durationMs) boundaries.add(resume);
		}
		const nextSample = Math.ceil(from / sampleMs) * sampleMs;
		if (from >= to || nextSample < to) continue;
		// Start a batch inside a trim that the regular grid would miss, then
		// resume that grid so sampling for neighboring clips is unchanged.
		boundaries.add(from + (to - from) / 2);
		if (nextSample < durationMs) boundaries.add(nextSample);
	}
	return [...boundaries, durationMs].sort((a, b) => a - b);
}

export async function scanRecording(
	input: Pick<ScanRequest, "path" | "crop" | "modes">,
	durationMs: number,
	clips: readonly ClipRegion[],
	signal: AbortSignal,
	progress: (value: ScanProgress) => void,
	run = window.electronAPI.scanMaskRegions,
) {
	if (!Number.isFinite(durationMs) || durationMs <= 0)
		throw new Error("Recording duration unavailable");
	const frames: DetectionFrame[] = [];
	const modes = input.modes.filter(
		(mode) => mode !== "sensitive" || !input.modes.includes("text"),
	);
	// Exclude Vision's cold start from the rate used for the remaining footage.
	let firstBatchAt = 0;
	let firstBatchEnd = 0;
	let startMs = 0;
	for (const endMs of scanBoundaries(durationMs, clips)) {
		signal.throwIfAborted();
		const batch = await run({ ...input, modes, startMs, endMs, more: endMs < durationMs });
		signal.throwIfAborted();
		frames.push(...batch);
		const now = performance.now();
		if (startMs === 0) {
			firstBatchAt = now;
			firstBatchEnd = endMs;
		}
		const percent = (100 * endMs) / durationMs;
		const remainingSeconds =
			startMs > 0 && endMs < durationMs
				? Math.ceil(
						((now - firstBatchAt) * (durationMs - endMs)) /
							(endMs - firstBatchEnd) /
							1000,
					)
				: undefined;
		progress({ percent, remainingSeconds });
		startMs = endMs;
	}
	return timelineMatches(frames, clips);
}

export function groupMaskMatches(matches: MaskMatch[], scanCrop?: CropRegion) {
	if (!matches.length) return;
	let startMs = Infinity;
	let endMs = -Infinity;
	for (const match of matches) {
		startMs = Math.min(startMs, match.startMs);
		endMs = Math.max(endMs, match.endMs);
	}
	// Freeze the shared group clock once, including gaps between distinct detections.
	const holds = relativeMaskSections(matches[0].timelineHolds ?? [], startMs, endMs);
	const clock = { offsetMs: 0, rate: 1, ...(holds?.length && { holds }) };
	const areas = matches.map((match) => {
		const start = maskElapsed(clock, startMs, match.startMs);
		const end = maskElapsed(clock, startMs, match.endMs);
		return {
			startMs: start,
			// A held-only detection spans one point on the stopped clock. Give it
			// one microsecond of coverage without advancing the shared clock.
			endMs: end > start ? end : start + 0.001,
			...(match.endExclusive && { endExclusive: true }),
			position: match.position,
			size: match.size,
			maskTrack: match.maskTrack,
		};
	});
	const maskGroup: MaskGroup = { ...clock, areas, scanCrop };
	return { startMs, endMs, maskGroup };
}
