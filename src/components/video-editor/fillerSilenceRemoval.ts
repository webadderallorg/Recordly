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
	removeFillers: boolean;
	removeSilences: boolean;
	/** Gaps between spoken words at least this long count as silence. */
	minSilenceMs: number;
	/** Pause left in place where a silence is cut, so speech does not run together. */
	keepPauseMs: number;
}

export const DEFAULT_REMOVAL_OPTIONS: RemovalOptions = {
	removeFillers: true,
	removeSilences: true,
	minSilenceMs: 1000,
	keepPauseMs: 300,
};

const FILLER_PATTERN = /^(?:u+m+|u+h+|e+r+m+|h+m+|m+h?m+)$/;

export function isFillerWord(text: string): boolean {
	return FILLER_PATTERN.test(text.toLowerCase().replace(/[^\p{L}]/gu, ""));
}

interface TimedWord {
	text: string;
	startMs: number;
	endMs: number;
}

function collectWords(cues: CaptionCue[]): TimedWord[] {
	return cues
		.flatMap((cue) => cue.words ?? [])
		.filter(
			(word) =>
				Number.isFinite(word.startMs) &&
				Number.isFinite(word.endMs) &&
				word.endMs > word.startMs,
		)
		.sort((left, right) => left.startMs - right.startMs);
}

function mergeRanges(ranges: SourceRemovalRange[]): SourceRemovalRange[] {
	const merged: SourceRemovalRange[] = [];
	for (const range of [...ranges].sort((left, right) => left.startMs - right.startMs)) {
		const previous = merged[merged.length - 1];
		if (previous && range.startMs <= previous.endMs) {
			previous.endMs = Math.max(previous.endMs, range.endMs);
			if (range.kind === "silence") previous.kind = "silence";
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
		if (isFillerWord(word.text)) {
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

	return mergeRanges(ranges).map((range) => ({
		...range,
		startMs: Math.round(range.startMs),
		endMs: Math.round(range.endMs),
	}));
}

/** Keep only the parts of the ranges that still fall inside a clip's source footage. */
export function restrictRangesToClips(
	ranges: SourceRemovalRange[],
	clips: ClipRegion[],
): SourceRemovalRange[] {
	return ranges.flatMap((range) =>
		clips.flatMap((clip) => {
			const startMs = Math.max(range.startMs, getClipSourceStartMs(clip));
			const endMs = Math.min(range.endMs, getClipSourceEndMs(clip));
			return endMs > startMs ? [{ ...range, startMs, endMs }] : [];
		}),
	);
}

export function summarizeRemovalRanges(ranges: SourceRemovalRange[]) {
	let fillerCount = 0;
	let silenceCount = 0;
	let removedMs = 0;
	for (const range of ranges) {
		if (range.kind === "filler") fillerCount += 1;
		else silenceCount += 1;
		removedMs += range.endMs - range.startMs;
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
}): { pieces: ClipRegion[]; inheritedFrom: Record<string, string> } | null {
	const ranges = mergeRanges(params.ranges);
	if (ranges.length === 0) return null;

	const pieces: ClipRegion[] = [];
	const inheritedFrom: Record<string, string> = {};
	let changed = false;

	for (const clip of sortClipRegions(params.clipRegions)) {
		const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1;
		const sourceStart = getClipSourceStartMs(clip);
		const sourceEnd = Math.round(sourceStart + (clip.endMs - clip.startMs) * speed);

		const kept: Array<[number, number]> = [];
		let cursor = sourceStart;
		for (const range of ranges) {
			if (range.endMs <= cursor || range.startMs >= sourceEnd) continue;
			if (range.startMs > cursor) kept.push([cursor, range.startMs]);
			cursor = Math.max(cursor, range.endMs);
		}
		if (cursor < sourceEnd) kept.push([cursor, sourceEnd]);

		const viable = kept.filter(([from, to]) => Math.round((to - from) / speed) >= 1);
		if (viable.length === 1 && viable[0][0] === sourceStart && viable[0][1] === sourceEnd) {
			pieces.push(clip);
			continue;
		}
		changed = true;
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
			pieces.push(piece);
		});
	}

	return changed && pieces.length > 0 ? { pieces, inheritedFrom } : null;
}
