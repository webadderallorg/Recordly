import {
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	sortClipRegions,
} from "./types";

/** How much footage before a mistake marker is suggested for removal. */
export const MISTAKE_CUT_LEAD_MS = 5000;
/** Leftover footage shorter than this is dropped instead of kept as a sliver clip. */
export const MISTAKE_CUT_MIN_KEEP_MS = 100;

export interface SourceRange {
	startMs: number;
	endMs: number;
}

/** Recording times (source ms) of mistake markers: finite, rounded, sorted and unique. */
export function normalizeMistakeMarkers(markers: unknown): number[] {
	if (!Array.isArray(markers)) return [];
	const times = markers
		.map((marker) =>
			typeof marker === "number" ? marker : (marker as { timeMs?: unknown } | null)?.timeMs,
		)
		.filter((time): time is number => typeof time === "number" && Number.isFinite(time))
		.map((time) => Math.max(0, Math.round(time)));
	return [...new Set(times)].sort((a, b) => a - b);
}

function safeSpeed(clip: ClipRegion) {
	return Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
}

/**
 * Source ranges still worth cutting: the `leadMs` before each marker, clamped to
 * the start of the clip that plays the marker and merged when they overlap.
 * Markers that no longer sit inside kept footage (for example because their cut
 * was already applied) produce nothing.
 */
export function buildMistakeCutRanges(
	markers: number[],
	clips: ClipRegion[],
	leadMs = MISTAKE_CUT_LEAD_MS,
): SourceRange[] {
	const ranges: SourceRange[] = [];
	for (const markerMs of normalizeMistakeMarkers(markers)) {
		const clip = clips.find(
			(candidate) =>
				markerMs > getClipSourceStartMs(candidate) &&
				markerMs <= getClipSourceEndMs(candidate),
		);
		if (!clip) continue;
		const startMs = Math.max(getClipSourceStartMs(clip), markerMs - Math.max(0, leadMs));
		if (markerMs > startMs) ranges.push({ startMs, endMs: markerMs });
	}

	const merged: SourceRange[] = [];
	for (const range of ranges.sort((a, b) => a.startMs - b.startMs)) {
		const previous = merged[merged.length - 1];
		if (previous && range.startMs <= previous.endMs) {
			previous.endMs = Math.max(previous.endMs, range.endMs);
		} else {
			merged.push({ ...range });
		}
	}
	return merged;
}

/** Timeline spans covered by the given source ranges, for drawing suggestions. */
export function getMistakeCutTimelineSpans(ranges: SourceRange[], clips: ClipRegion[]) {
	return sortClipRegions(clips).flatMap((clip) => {
		const sourceStartMs = getClipSourceStartMs(clip);
		const sourceEndMs = getClipSourceEndMs(clip);
		const speed = safeSpeed(clip);
		return ranges.flatMap((range) => {
			const start = Math.max(range.startMs, sourceStartMs);
			const end = Math.min(range.endMs, sourceEndMs);
			if (end <= start) return [];
			return [
				{
					startMs: Math.round(clip.startMs + (start - sourceStartMs) / speed),
					endMs: Math.min(
						clip.endMs,
						Math.round(clip.startMs + (end - sourceStartMs) / speed),
					),
				},
			];
		});
	});
}

/**
 * Plan removing source ranges from every clip. `split` is the timeline with each
 * affected clip split at the range edges in place (nothing moves yet), and
 * `kept` is the subset that survives; callers repack `kept` and ripple effects
 * from `split` so every effect follows the piece it was on. The first kept piece
 * of a clip keeps its id. Returns null when nothing would change or nothing
 * would be left.
 */
export function planMistakeCuts(params: {
	clips: ClipRegion[];
	ranges: SourceRange[];
	createId: () => string;
	minKeepMs?: number;
}): { split: ClipRegion[]; kept: ClipRegion[]; inheritedIds: Record<string, string> } | null {
	const { ranges, createId, minKeepMs = MISTAKE_CUT_MIN_KEEP_MS } = params;
	const sortedRanges = [...ranges]
		.filter((range) => range.endMs > range.startMs)
		.sort((a, b) => a.startMs - b.startMs);
	const split: ClipRegion[] = [];
	const kept: ClipRegion[] = [];
	const inheritedIds: Record<string, string> = {};
	let changed = false;

	for (const clip of sortClipRegions(params.clips)) {
		const sourceStartMs = getClipSourceStartMs(clip);
		const sourceEndMs = getClipSourceEndMs(clip);
		const pieces: (SourceRange & { cut: boolean })[] = [];
		let cursor = sourceStartMs;
		for (const range of sortedRanges) {
			const start = Math.max(range.startMs, cursor);
			const end = Math.min(range.endMs, sourceEndMs);
			if (end <= start) continue;
			if (start > cursor) pieces.push({ startMs: cursor, endMs: start, cut: false });
			pieces.push({ startMs: start, endMs: end, cut: true });
			cursor = end;
		}
		if (pieces.length === 0) {
			split.push(clip);
			kept.push(clip);
			continue;
		}
		changed = true;
		if (cursor < sourceEndMs) pieces.push({ startMs: cursor, endMs: sourceEndMs, cut: false });

		const speed = safeSpeed(clip);
		const toTimeline = (sourceMs: number) =>
			sourceMs >= sourceEndMs
				? clip.endMs
				: Math.round(clip.startMs + (sourceMs - sourceStartMs) / speed);
		let keptOriginalId = false;
		for (const piece of pieces) {
			const keep = !piece.cut && piece.endMs - piece.startMs >= minKeepMs;
			const id = keep && !keptOriginalId ? clip.id : createId();
			if (keep && id !== clip.id) inheritedIds[id] = clip.id;
			keptOriginalId ||= keep;
			const region: ClipRegion = {
				...clip,
				id,
				startMs: toTimeline(piece.startMs),
				endMs: toTimeline(piece.endMs),
				sourceStartMs: piece.startMs,
			};
			if (region.endMs <= region.startMs) continue;
			split.push(region);
			if (keep) kept.push(region);
		}
	}

	return changed && kept.length > 0 ? { split, kept, inheritedIds } : null;
}

/**
 * Shorten regions that would run past the end of the timeline after a cut, in
 * the same edit, so one Undo restores the timeline as it was. Regions keep at
 * least their start; the timeline still applies its minimum length afterwards.
 */
export function clampRegionsToEnd<T extends { startMs: number; endMs: number }>(
	regions: T[],
	endMs: number,
): T[] {
	return regions.map((region) =>
		region.endMs > endMs ? { ...region, endMs: Math.max(region.startMs, endMs) } : region,
	);
}
