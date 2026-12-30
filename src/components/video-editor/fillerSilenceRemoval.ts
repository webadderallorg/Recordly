import { chooseVariant } from "./captionTracks";
import { withSourceEnd } from "./clipSpanChange";
import {
	type CaptionCue,
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	sortClipRegions,
} from "./types";

export type RemovalKind = "filler" | "silence";

export interface SourceRemovalRange {
	startMs: number;
	endMs: number;
	kind: RemovalKind;
}

export interface RemovalOptions {
	/** Original speech language. Unknown languages allow pause removal only. */
	language: string;
	removeFillers: boolean;
	removeSilences: boolean;
	/** Gaps between spoken words at least this long count as silence. */
	minSilenceMs: number;
	/** Pause left in place where a silence is cut, so speech does not run together. */
	keepPauseMs: number;
}

export const DEFAULT_REMOVAL_OPTIONS: RemovalOptions = {
	language: "auto",
	removeFillers: true,
	removeSilences: true,
	minSilenceMs: 1000,
	keepPauseMs: 300,
};

// Keep lists conservative. For example, "um" is ordinary speech in German and Portuguese.
const FILLER_PATTERNS = new Map([
	["de", /^(?:äh+|äh+m+|hm+)$/u],
	["en", /^(?:u+m+|u+h+|e+r+m+|h+m+|m+h?m+)$/u],
	["es", /^(?:eh+|em+|eh+m+)$/u],
	["fr", /^(?:euh+|euh+m+|hum+)$/u],
	["it", /^(?:eh+m+|uh+m+|mh+m+)$/u],
	["ja", /^(?:えーと|えっと|うーん)$/u],
	["ko", /^(?:음+|어어+)$/u],
	["nl", /^(?:uh+|uh+m+|eh+m+)$/u],
	["pt", /^(?:hmm+|ãh+|humm+)$/u],
	["ru", /^(?:э{2,}|э-э+|м-м+)$/u],
	["tr", /^(?:ı{2,}|ee+|hmm+)$/u],
	["vi", /^(?:ừm+|ờm+)$/u],
	["zh", /^(?:呃+|嗯嗯+)$/u],
]);

export const FILLER_LANGUAGES = [...FILLER_PATTERNS.keys()];

export function fillerLanguage(language: string) {
	const base = language.toLowerCase().split("-")[0];
	return FILLER_PATTERNS.has(base) ? base : "off";
}

export function isFillerWord(text: string, language: string): boolean {
	const pattern = FILLER_PATTERNS.get(fillerLanguage(language));
	return (
		pattern?.test(
			text
				.normalize()
				.toLowerCase()
				.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, ""),
		) ?? false
	);
}

interface TimedWord {
	text: string;
	startMs: number;
	endMs: number;
	/** Whole-cue stand-in for speech without word timings; never a filler. */
	cue?: boolean;
}

function isTimed(word: { startMs: number; endMs: number }) {
	return (
		Number.isFinite(word.startMs) && Number.isFinite(word.endMs) && word.endMs > word.startMs
	);
}

/**
 * Cues without word timings (manual captions) still mark speech. Their whole span
 * counts as one spoken word so a pause is never cut through them.
 */
function collectWords(cues: CaptionCue[]): TimedWord[] {
	return cues
		.flatMap((cue): TimedWord[] => {
			// A translation may have different words and timings from the source audio.
			const timed = (chooseVariant(cue, "original")?.words ?? []).filter(isTimed);
			if (timed.length > 0) return timed;
			return isTimed(cue)
				? [{ text: cue.text, startMs: cue.startMs, endMs: cue.endMs, cue: true }]
				: [];
		})
		.sort((left, right) => left.startMs - right.startMs);
}

function mergeRanges(ranges: SourceRemovalRange[]): SourceRemovalRange[] {
	const merged: SourceRemovalRange[] = [];
	for (const range of [...ranges].sort((left, right) => left.startMs - right.startMs)) {
		const previous = merged[merged.length - 1];
		if (previous && range.startMs <= previous.endMs) {
			previous.endMs = Math.max(previous.endMs, range.endMs);
		} else {
			merged.push({ ...range });
		}
	}
	return merged;
}

/** Source-time ranges holding filler words and long pauses, from caption word timings. */
export function findRemovalRanges(
	cues: CaptionCue[],
	options: RemovalOptions = DEFAULT_REMOVAL_OPTIONS,
): SourceRemovalRange[] {
	const words = collectWords(cues);
	const ranges: SourceRemovalRange[] = [];
	const halfPause = Math.max(0, options.keepPauseMs) / 2;
	let spokenEndMs: number | null = null;
	let fillersSincePrevious: TimedWord[] = [];

	const flushFillers = () => {
		if (options.removeFillers) {
			for (const filler of fillersSincePrevious) {
				ranges.push({ startMs: filler.startMs, endMs: filler.endMs, kind: "filler" });
			}
		}
		fillersSincePrevious = [];
	};

	for (const word of words) {
		if (options.removeFillers && !word.cue && isFillerWord(word.text, options.language)) {
			fillersSincePrevious.push(word);
			continue;
		}
		if (
			spokenEndMs !== null &&
			options.removeSilences &&
			word.startMs - spokenEndMs >= options.minSilenceMs
		) {
			const startMs = spokenEndMs + halfPause;
			const endMs = word.startMs - halfPause;
			if (endMs > startMs) ranges.push({ startMs, endMs, kind: "silence" });
		}
		flushFillers();
		spokenEndMs = Math.max(spokenEndMs ?? word.endMs, word.endMs);
	}
	flushFillers();

	// Detections stay separate so the preview can count each filler and pause. Overlaps
	// are merged only when the cuts are applied.
	return ranges
		.map((range) => ({
			...range,
			startMs: Math.round(range.startMs),
			endMs: Math.round(range.endMs),
		}))
		.sort((left, right) => left.startMs - right.startMs);
}

function clipSpeed(clip: ClipRegion) {
	return Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
}

/**
 * What applying the ranges to these clips would remove. Counts are per detection
 * that still overlaps footage in a clip; `removedMs` is timeline time, so it
 * follows clip speed and counts overlapping detections once.
 */
export function summarizeRemovalRanges(ranges: SourceRemovalRange[], clips: ClipRegion[]) {
	const spans = clips.map((clip) => ({
		startMs: getClipSourceStartMs(clip),
		endMs: getClipSourceEndMs(clip),
		speed: clipSpeed(clip),
	}));
	// A sliver under one timeline millisecond is rounding left behind by an earlier
	// cut, and the planner cannot cut it, so it must not keep the preview enabled.
	const overlapMs = (range: SourceRemovalRange, span: (typeof spans)[number]) =>
		(Math.min(range.endMs, span.endMs) - Math.max(range.startMs, span.startMs)) / span.speed;
	const overlapsFootage = (range: SourceRemovalRange) =>
		spans.some((span) => overlapMs(range, span) >= 1);
	let fillerCount = 0;
	let silenceCount = 0;
	for (const range of ranges.filter(overlapsFootage)) {
		if (range.kind === "filler") fillerCount += 1;
		else silenceCount += 1;
	}
	let removedMs = 0;
	for (const range of mergeRanges(ranges)) {
		for (const span of spans) {
			const removable = overlapMs(range, span);
			if (removable >= 1) removedMs += removable;
		}
	}
	return { fillerCount, silenceCount, removedMs };
}

/**
 * Cut source-time ranges out of the clips. The returned pieces keep their
 * original timeline positions (gaps left open) so the caller can ripple zooms,
 * annotations and audio from them before packing the sequence. The first piece
 * of each clip keeps its id; later pieces get new ids.
 */
export function planSourceRangeRemoval(params: {
	clipRegions: ClipRegion[];
	ranges: SourceRemovalRange[];
	createId: () => string;
}): {
	pieces: ClipRegion[];
	cuts: SourceRemovalRange[];
	inheritedFrom: Record<string, string>;
} | null {
	const ranges = mergeRanges(params.ranges);
	if (ranges.length === 0) return null;

	const pieces: ClipRegion[] = [];
	const inheritedFrom: Record<string, string> = {};
	const appliedCuts: SourceRemovalRange[] = [];

	for (const clip of sortClipRegions(params.clipRegions)) {
		const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
		const sourceStart = getClipSourceStartMs(clip);
		const sourceEnd = getClipSourceEndMs(clip);

		const kept: Array<[number, number]> = [];
		let cursor = sourceStart;
		// Overlaps under one timeline millisecond are rounding from an earlier cut.
		const cuts = ranges.filter(
			(range) =>
				(Math.min(range.endMs, sourceEnd) - Math.max(range.startMs, sourceStart)) / speed >=
				1,
		);
		for (const range of cuts) {
			if (range.endMs <= cursor || range.startMs >= sourceEnd) continue;
			appliedCuts.push({
				...range,
				startMs: Math.max(range.startMs, cursor),
				endMs: Math.min(range.endMs, sourceEnd),
			});
			if (range.startMs > cursor) kept.push([cursor, range.startMs]);
			cursor = Math.max(cursor, range.endMs);
		}
		if (cursor < sourceEnd) kept.push([cursor, sourceEnd]);

		const viable = kept.filter(([from, to]) => Math.round((to - from) / speed) >= 1);
		if (viable.length === 1 && viable[0][0] === sourceStart && viable[0][1] === sourceEnd) {
			pieces.push(clip);
			continue;
		}
		viable.forEach(([from, to], index) => {
			const startMs = clip.startMs + Math.round((from - sourceStart) / speed);
			const piece: ClipRegion = {
				...clip,
				id: index === 0 ? clip.id : params.createId(),
				sourceStartMs: from,
				startMs,
				endMs: startMs + Math.max(1, Math.round((to - from) / speed)),
			};
			if (index > 0) inheritedFrom[piece.id] = clip.id;
			pieces.push(withSourceEnd(piece, to));
		});
	}

	return appliedCuts.length ? { pieces, inheritedFrom, cuts: mergeRanges(appliedCuts) } : null;
}
