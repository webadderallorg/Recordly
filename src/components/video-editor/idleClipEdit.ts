import { packClipSequence } from "./clipSequence";
import { changeClipSpeed } from "./clipSpanChange";
import {
	type ClipRegion,
	type CursorTelemetryPoint,
	getClipSourceStartMs,
	sortClipRegions,
} from "./types";

/** Stretches without cursor activity at least this long are considered idle. */
export const DEFAULT_IDLE_MIN_DURATION_MS = 3000;
/** Footage kept at normal speed on each side of an idle stretch next to activity. */
export const DEFAULT_IDLE_EDGE_MARGIN_MS = 500;
export const DEFAULT_IDLE_SPEED = 4;
/** Normalized cursor travel that counts as movement rather than jitter. */
export const IDLE_MOVE_THRESHOLD = 0.003;
/** Sampling gaps longer than this are unknown activity, never idle. */
export const IDLE_MAX_SAMPLE_GAP_MS = 1000;
/** Idle pieces (and leftovers at clip edges) shorter than this are not worth a clip. */
export const MIN_IDLE_PIECE_MS = 250;

export interface TimeRange {
	startMs: number;
	endMs: number;
}

export interface IdleDetectionOptions {
	minIdleMs?: number;
	edgeMarginMs?: number;
	moveThreshold?: number;
	maxSampleGapMs?: number;
	/** Source duration; lets idle stretches reach the very start and end of the recording. */
	durationMs?: number;
}

interface IdleCandidate extends TimeRange {
	marginStart: boolean;
	marginEnd: boolean;
}

/** Sort and union overlapping or touching ranges. */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
	const merged: TimeRange[] = [];
	for (const range of [...ranges]
		.filter((candidate) => candidate.endMs > candidate.startMs)
		.sort((left, right) => left.startMs - right.startMs)) {
		const previous = merged[merged.length - 1];
		if (previous && range.startMs <= previous.endMs) {
			previous.endMs = Math.max(previous.endMs, range.endMs);
		} else {
			merged.push({ startMs: range.startMs, endMs: range.endMs });
		}
	}
	return merged;
}

/** Remove every excluded span from the ranges, dropping leftovers below `minLengthMs`. */
export function subtractRanges(
	ranges: TimeRange[],
	excluded: TimeRange[],
	minLengthMs = MIN_IDLE_PIECE_MS,
): TimeRange[] {
	const blocks = mergeRanges(excluded);
	return mergeRanges(ranges).flatMap((range) => {
		const pieces: TimeRange[] = [];
		let cursor = range.startMs;
		for (const block of blocks) {
			if (block.endMs <= cursor || block.startMs >= range.endMs) continue;
			if (block.startMs > cursor) pieces.push({ startMs: cursor, endMs: block.startMs });
			cursor = Math.max(cursor, block.endMs);
		}
		if (cursor < range.endMs) pieces.push({ startMs: cursor, endMs: range.endMs });
		return pieces.filter((piece) => piece.endMs - piece.startMs >= minLengthMs);
	});
}

function isInteraction(sample: CursorTelemetryPoint): boolean {
	return sample.interactionType !== undefined && sample.interactionType !== "move";
}

/**
 * Find source-time stretches with no cursor movement, clicks or cursor visibility
 * changes that last at least `minIdleMs`. Edges next to activity keep
 * `edgeMarginMs` of normal-speed footage.
 *
 * Keyboard input is not recorded, and only the Linux portal telemetry records
 * pointer visibility, so typing with a still pointer counts as idle on macOS and
 * Windows. The edit is a single undo step.
 */
export function detectIdleRanges(
	samples: CursorTelemetryPoint[],
	options: IdleDetectionOptions = {},
): TimeRange[] {
	const minIdleMs = options.minIdleMs ?? DEFAULT_IDLE_MIN_DURATION_MS;
	const edgeMarginMs = Math.max(0, options.edgeMarginMs ?? DEFAULT_IDLE_EDGE_MARGIN_MS);
	const moveThreshold = options.moveThreshold ?? IDLE_MOVE_THRESHOLD;
	const maxSampleGapMs = options.maxSampleGapMs ?? IDLE_MAX_SAMPLE_GAP_MS;
	const durationMs = options.durationMs;

	const sorted = samples
		.filter(
			(sample) =>
				Number.isFinite(sample.timeMs) &&
				Number.isFinite(sample.cx) &&
				Number.isFinite(sample.cy),
		)
		.sort((left, right) => left.timeMs - right.timeMs);
	if (sorted.length < 2) return [];

	const candidates: IdleCandidate[] = [];
	const first = sorted[0];
	// Telemetry starts a sample interval after the recording does.
	const startsAtRecording = first.timeMs <= maxSampleGapMs && !isInteraction(first);
	let idle: IdleCandidate = {
		startMs: startsAtRecording ? 0 : first.timeMs,
		endMs: first.timeMs,
		marginStart: !startsAtRecording,
		marginEnd: true,
	};
	let anchor = first;
	let visible = first.cursorVisible;

	for (let index = 1; index < sorted.length; index++) {
		const previous = sorted[index - 1];
		const sample = sorted[index];
		if (sample.timeMs - previous.timeMs > maxSampleGapMs) {
			candidates.push({ ...idle, endMs: previous.timeMs });
			idle = {
				startMs: sample.timeMs,
				endMs: sample.timeMs,
				marginStart: true,
				marginEnd: true,
			};
			anchor = sample;
			visible = sample.cursorVisible ?? visible;
			continue;
		}

		const moved = Math.hypot(sample.cx - anchor.cx, sample.cy - anchor.cy) > moveThreshold;
		const visibilityChanged =
			sample.cursorVisible !== undefined &&
			visible !== undefined &&
			sample.cursorVisible !== visible;
		if (sample.cursorVisible !== undefined) visible = sample.cursorVisible;
		if (!moved && !visibilityChanged && !isInteraction(sample)) continue;

		candidates.push({ ...idle, endMs: sample.timeMs });
		idle = { startMs: sample.timeMs, endMs: sample.timeMs, marginStart: true, marginEnd: true };
		anchor = sample;
	}

	const last = sorted[sorted.length - 1];
	const reachesEnd =
		durationMs !== undefined &&
		Number.isFinite(durationMs) &&
		durationMs - last.timeMs <= maxSampleGapMs;
	candidates.push({
		...idle,
		endMs: reachesEnd ? Math.max(last.timeMs, durationMs as number) : last.timeMs,
		marginEnd: !reachesEnd,
	});

	return candidates.flatMap((candidate) => {
		if (candidate.endMs - candidate.startMs < minIdleMs) return [];
		const startMs = Math.round(candidate.startMs + (candidate.marginStart ? edgeMarginMs : 0));
		const endMs = Math.round(candidate.endMs - (candidate.marginEnd ? edgeMarginMs : 0));
		return endMs - startMs >= MIN_IDLE_PIECE_MS ? [{ startMs, endMs }] : [];
	});
}

export type IdleClipEditMode = "speed" | "cut";

export interface IdleClipEditPlan {
	/** The original clips split at idle boundaries; same timeline mapping as before. */
	splitClips: ClipRegion[];
	/** The resulting sequence. */
	clipRegions: ClipRegion[];
	/** Original clip id for every piece in `splitClips`. */
	parentIds: Record<string, string>;
	idleCount: number;
}

/**
 * Split normal-speed clips at idle source ranges and speed those pieces up (or
 * drop them). Clips the user already retimed are left untouched.
 */
export function planIdleClipEdit(params: {
	clipRegions: ClipRegion[];
	idleRanges: TimeRange[];
	mode: IdleClipEditMode;
	speed?: number;
	/** Source ranges that must keep their footage (e.g. legacy speed regions). */
	excludedRanges?: TimeRange[];
	createId: () => string;
}): IdleClipEditPlan | null {
	const { clipRegions, mode, createId } = params;
	const excludedRanges = mergeRanges(params.excludedRanges ?? []);
	const overlapsExcluded = (startMs: number, endMs: number) =>
		excludedRanges.some((range) => range.startMs < endMs && range.endMs > startMs);
	const speed = params.speed ?? DEFAULT_IDLE_SPEED;
	if (mode === "speed" && (!Number.isFinite(speed) || speed <= 1)) return null;
	const idleRanges = mergeRanges(params.idleRanges);

	const splitClips: ClipRegion[] = [];
	const edited: ClipRegion[] = [];
	const parentIds: Record<string, string> = {};
	let idleCount = 0;

	for (const clip of sortClipRegions(clipRegions)) {
		const sourceStartMs = getClipSourceStartMs(clip);
		const sourceEndMs = sourceStartMs + (clip.endMs - clip.startMs);
		const pieces: Array<TimeRange & { idle: boolean }> = [];
		if ((clip.speed ?? 1) === 1) {
			let cursor = sourceStartMs;
			for (const range of idleRanges) {
				let startMs = Math.max(range.startMs, cursor);
				let endMs = Math.min(range.endMs, sourceEndMs);
				if (endMs - startMs < MIN_IDLE_PIECE_MS) continue;
				// Avoid leaving slivers of normal-speed footage at the clip edges,
				// unless the sliver is footage that must be kept.
				if (startMs - cursor < MIN_IDLE_PIECE_MS && !overlapsExcluded(cursor, startMs)) {
					startMs = cursor;
				}
				if (
					sourceEndMs - endMs < MIN_IDLE_PIECE_MS &&
					!overlapsExcluded(endMs, sourceEndMs)
				) {
					endMs = sourceEndMs;
				}
				if (startMs > cursor) pieces.push({ startMs: cursor, endMs: startMs, idle: false });
				pieces.push({ startMs, endMs, idle: true });
				cursor = endMs;
			}
			if (pieces.length > 0 && cursor < sourceEndMs) {
				pieces.push({ startMs: cursor, endMs: sourceEndMs, idle: false });
			}
		}

		if (pieces.length === 0) {
			splitClips.push(clip);
			edited.push(clip);
			parentIds[clip.id] = clip.id;
			continue;
		}

		pieces.forEach((piece, index) => {
			const id = index === 0 ? clip.id : createId();
			const split: ClipRegion = {
				...clip,
				id,
				sourceStartMs: piece.startMs,
				startMs: clip.startMs + piece.startMs - sourceStartMs,
				endMs: clip.startMs + piece.endMs - sourceStartMs,
			};
			splitClips.push(split);
			parentIds[id] = clip.id;
			if (!piece.idle) {
				edited.push(split);
				return;
			}
			idleCount++;
			if (mode === "cut") return;
			edited.push(changeClipSpeed(split, speed));
		});
	}

	// Distinguish a blocked cut of all footage from a recording without idle sections.
	if (idleCount === 0) return null;
	return { splitClips, clipRegions: packClipSequence(edited), parentIds, idleCount };
}
