import { packClipSequence } from "./clipSequence";
import { withSourceEnd } from "./clipSpanChange";
import {
	type CaptionCue,
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	getSafeClipSpeed,
	type SourceAudioTrackSettings,
	sortClipRegions,
} from "./types";

/** A span in source (recording) time. */
export interface SourceRange {
	startMs: number;
	endMs: number;
}

/** A kept span of the old timeline. Time between kept spans was cut. */
export interface KeptSpan {
	startMs: number;
	endMs: number;
}

export interface SourceCutResult {
	originalClipById: Map<string, string>;
	clips: ClipRegion[];
	kept: KeptSpan[];
	removedMs: number;
}

/** Pauses shorter than this are normal speech rhythm and stay. */
export const DEAD_AIR_MIN_PAUSE_MS = 1_000;
/** A long pause is cut down to this total, split evenly around the cut. */
export const DEAD_AIR_KEEP_MS = 250;
/** Whole-word fillers only. "like" is left out because it is usually a real word. */
export const FILLER_WORDS: readonly string[] = ["um", "uh", "er", "ah"];

/** Silences are the ffmpeg `silencedetect` output. A trailing silence has `endMs: Infinity`. */
export function planDeadAirCuts(silences: SourceRange[]): SourceRange[] {
	const inset = DEAD_AIR_KEEP_MS / 2;
	return silences
		.filter((silence) => silence.endMs - silence.startMs >= DEAD_AIR_MIN_PAUSE_MS)
		.map((silence) => ({ startMs: silence.startMs + inset, endMs: silence.endMs - inset }));
}

export function planFillerCuts(cues: CaptionCue[]): SourceRange[] {
	return cues.flatMap((cue) =>
		(cue.words ?? [])
			.filter((word) => FILLER_WORDS.includes(word.text.toLowerCase().replace(/[^a-z]/g, "")))
			.map((word) => ({ startMs: word.startMs, endMs: word.endMs })),
	);
}

/**
 * Remove source-time ranges from the clip sequence, then close the gaps. Each clip is
 * split around the ranges it covers. The first piece keeps the clip id; later pieces
 * take `createId()`.
 */
export function applySourceCuts(
	clips: ClipRegion[],
	ranges: SourceRange[],
	createId: () => string,
): SourceCutResult {
	const ordered = sortClipRegions(clips);
	const originalClipById = new Map<string, string>();
	const pieces: ClipRegion[] = [];
	const kept: KeptSpan[] = [];

	for (const clip of ordered) {
		const speed = getSafeClipSpeed(clip);
		const sourceStartMs = getClipSourceStartMs(clip);
		const sourceEndMs = getClipSourceEndMs(clip);
		const cuts = ranges
			.map((range) => ({
				startMs: Math.max(sourceStartMs, Math.round(range.startMs)),
				endMs: Math.min(sourceEndMs, Math.round(range.endMs)),
			}))
			.filter((range) => range.endMs > range.startMs)
			.sort((a, b) => a.startMs - b.startMs);
		let cursor = sourceStartMs;
		let first = true;
		const retain = (from: number, to: number) => {
			if (to <= from) return;
			const id = first ? clip.id : createId();
			first = false;
			originalClipById.set(id, clip.id);
			const startMs = clip.startMs + Math.round((from - sourceStartMs) / speed);
			// Rounding both timeline boundaries independently can cross a recording's out-point.
			const duration =
				cuts.length === 0
					? clip.endMs - clip.startMs
					: Math.max(1, Math.round((to - from) / speed));
			const endMs = startMs + duration;
			pieces.push(withSourceEnd({ ...clip, id, startMs, endMs, sourceStartMs: from }, to));
			kept.push({ startMs, endMs });
		};
		for (const cut of cuts) {
			retain(cursor, cut.startMs);
			cursor = Math.max(cursor, cut.endMs);
		}
		retain(cursor, sourceEndMs);
	}

	const packed = packClipSequence(pieces);
	const durationOf = (list: Array<{ startMs: number; endMs: number }>) =>
		list.reduce((total, item) => total + item.endMs - item.startMs, 0);
	return {
		originalClipById,
		clips: packed,
		kept,
		removedMs: durationOf(ordered) - durationOf(packed),
	};
}

/** Each retained piece inherits an independent copy of its source clip's mix. */
export function audioSettingsAfterCuts(
	settings: Record<string, SourceAudioTrackSettings>,
	result: SourceCutResult,
): Record<string, SourceAudioTrackSettings> {
	const next: Record<string, SourceAudioTrackSettings> = {};
	for (const [id, original] of result.originalClipById) {
		const mix = settings[original];
		if (mix) next[id] = structuredClone(mix);
	}
	return next;
}
/** Map a pre-cut timeline time to its post-cut time. Cut time collapses to the cut point. */
export function mapTimeAfterCuts(timeMs: number, kept: KeptSpan[]): number {
	let mapped = 0;
	for (const span of kept) {
		mapped += Math.min(Math.max(timeMs - span.startMs, 0), span.endMs - span.startMs);
	}
	return Math.round(mapped);
}

/** Regions wholly inside a cut are dropped. Regions across a cut shrink to what remains. */
export function rippleRegionsAfterCuts<T extends { startMs: number; endMs: number }>(
	regions: T[],
	kept: KeptSpan[],
): T[] {
	return regions.flatMap((region) => {
		const startMs = mapTimeAfterCuts(region.startMs, kept);
		const endMs = mapTimeAfterCuts(region.endMs, kept);
		return endMs > startMs ? [{ ...region, startMs, endMs }] : [];
	});
}

/** Imported audio keeps its duration. Only its timeline anchor moves. */
export function rippleAnchorsAfterCuts<T extends { startMs: number; endMs: number }>(
	regions: T[],
	kept: KeptSpan[],
): T[] {
	return regions.map((region) => {
		const startMs = mapTimeAfterCuts(region.startMs, kept);
		return { ...region, startMs, endMs: startMs + region.endMs - region.startMs };
	});
}
