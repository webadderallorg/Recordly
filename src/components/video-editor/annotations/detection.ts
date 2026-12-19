import {
	type ClipRegion,
	type CropRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
} from "../types";
import { type DetectionFrame, matchDetections } from "./matching";
import { type MaskGroup, trackedMask } from "./tracking";

type ScanRequest = Parameters<Window["electronAPI"]["scanMaskRegions"]>[0];
export type DetectionMode = ScanRequest["modes"][number];
export type MaskMatch = ReturnType<typeof trackedMask> & {
	kind: "text" | "faces";
	startMs: number;
	endMs: number;
	previewMs: number;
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

// Match separately at cuts so a target never jumps across unrelated footage.
// Reused footage shares scan results but gets its own timeline timing.
export function timelineMatches(frames: DetectionFrame[], clips: readonly ClipRegion[]) {
	const matches: MaskMatch[] = [];
	for (const clip of clips) {
		const from = getClipSourceStartMs(clip),
			to = getClipSourceEndMs(clip);
		const first = lowerBound(frames, from),
			last = lowerBound(frames, to);
		const visible = frames.slice(first, last);
		if (!visible.length) continue;
		const time = (sourceMs: number) => clip.startMs + (sourceMs - from) / clip.speed;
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
			motion.maskTrack.offsetMs = (startMs - clip.startMs) * clip.speed;
			matches.push({ kind: run.kind, previewMs: timeMs, box, startMs, endMs, ...motion });
		}
	}
	return matches.sort((a, b) => a.startMs - b.startMs || a.previewMs - b.previewMs);
}

export type ScanProgress = { percent: number; remainingSeconds?: number };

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
	const batchMs = 5000;
	for (let startMs = 0; startMs < durationMs; startMs += batchMs) {
		signal.throwIfAborted();
		const endMs = Math.min(durationMs, startMs + batchMs);
		const batch = await run({ ...input, modes, startMs, endMs, more: endMs < durationMs });
		signal.throwIfAborted();
		frames.push(...batch);
		const now = performance.now();
		if (startMs === 0) firstBatchAt = now;
		const percent = (100 * endMs) / durationMs;
		const remainingSeconds =
			startMs > 0 && endMs < durationMs
				? Math.ceil(
						((now - firstBatchAt) * (durationMs - endMs)) / (endMs - batchMs) / 1000,
					)
				: undefined;
		progress({ percent, remainingSeconds });
	}
	return timelineMatches(frames, clips);
}

export function groupMaskMatches(matches: MaskMatch[]) {
	if (!matches.length) return;
	let startMs = Infinity;
	let endMs = -Infinity;
	for (const match of matches) {
		startMs = Math.min(startMs, match.startMs);
		endMs = Math.max(endMs, match.endMs);
	}
	const areas = matches.map((match) => ({
		startMs: match.startMs - startMs,
		endMs: match.endMs - startMs,
		position: match.position,
		size: match.size,
		maskTrack: match.maskTrack,
	}));
	const maskGroup: MaskGroup = { offsetMs: 0, rate: 1, areas };
	return { startMs, endMs, maskGroup };
}
