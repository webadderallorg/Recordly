import {
	captionWordsToText,
	distributeCaptionTokens,
	normalizeCaptionWords,
} from "./captionEditing";
import { chooseVariant } from "./captionTracks";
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

export interface SourceCutResult {
	originalClipById: Map<string, string>;
	clips: ClipRegion[];
	/** The retained pieces at their pre-ripple positions, with matching clip IDs. */
	before: ClipRegion[];
	originalEndMs: number;
	cuts: SourceRange[];
	removedMs: number;
}

/** Pauses shorter than this are normal speech rhythm and stay. */
export const DEAD_AIR_MIN_PAUSE_MS = 1_000;
/** A long pause is cut down to this total, split evenly around the cut. */
export const DEAD_AIR_KEEP_MS = 250;
/** Whole-word fillers only. "like" is left out because it is usually a real word. */
export const FILLER_WORDS: readonly string[] = ["um", "uh", "er", "ah"];
// Drawn-out and non-English hesitations. Some are real words elsewhere, which is why
// each term found in a transcript still has to be switched on before it is cut.
const FILLER_PATTERN =
	/^(?:u+m+|u+h+|u+h+m+|e+r+m+|h+m+|m+h?m+|äh+|äh+m+|eh+|eh+m+|em+|euh+|euh+m+|hum+|mh+m+|えーと|えっと|うーん|음+|어어+|ãh+|humm+|э{2,}|э-э+|м-м+|ı{2,}|ee+|ừm+|ờm+|呃+|嗯嗯+)$/u;

function fillerTerm(text: string) {
	return text
		.normalize()
		.toLowerCase()
		.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
}

/** The fillers this transcript actually contains, listed words first. */
export function fillerTerms(cues: CaptionCue[]): string[] {
	const spoken = cues.flatMap((cue) =>
		(chooseVariant(cue, "original")?.words ?? []).map((word) => fillerTerm(word.text)),
	);
	return [...new Set([...FILLER_WORDS, ...spoken.filter((term) => FILLER_PATTERN.test(term))])];
}

/** Silences are the ffmpeg `silencedetect` output. A trailing silence has `endMs: Infinity`. */
export function planDeadAirCuts(silences: SourceRange[], sourceEndMs: number): SourceRange[] {
	const inset = DEAD_AIR_KEEP_MS / 2;
	return silences
		.map(({ startMs, endMs }) => ({ startMs, endMs: Math.min(sourceEndMs, endMs) }))
		.filter((silence) => silence.endMs - silence.startMs >= DEAD_AIR_MIN_PAUSE_MS)
		.map((silence) => ({ startMs: silence.startMs + inset, endMs: silence.endMs - inset }));
}

export function planFillerCuts(
	cues: CaptionCue[],
	terms: readonly string[] = fillerTerms(cues),
): SourceRange[] {
	return cues.flatMap((cue) =>
		(chooseVariant(cue, "original")?.words ?? [])
			.filter((word) => terms.includes(fillerTerm(word.text)))
			.filter(
				(word) =>
					!cue.overlappingSystemSpeech?.some(
						(span) => span.startMs < word.endMs && span.endMs > word.startMs,
					),
			)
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
	const appliedCuts: SourceRange[] = [];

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
		appliedCuts.push(...cuts);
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
		before: pieces,
		originalEndMs: Math.max(0, ...ordered.map((clip) => clip.endMs)),
		cuts: appliedCuts.sort((a, b) => a.startMs - b.startMs),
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

// Untimed captions have no word positions to compare to a pause. Use each
// token once, preserving source order and leaving indivisible text intact.
function partitionCaptionText(text: string, spans: SourceRange[]) {
	const tokens = text.match(/\S+/g) ?? [];
	let offset = 0;
	return distributeCaptionTokens(tokens.length, spans).map((count) => {
		const part = tokens.slice(offset, offset + count).join(" ");
		offset += count;
		return part;
	});
}

// When there are fewer tokens than spans, each populated slot holds a single
// token. Reuse only the nearest one if another track needs an empty slot.
function nearestCaptionToken(parts: string[], index: number) {
	for (let offset = 1; offset < parts.length; offset++) {
		const token = parts[index - offset] || parts[index + offset];
		if (token) return token;
	}
	return "";
}

/** Captions stay on the source clock. Each retained phrase has its own text so
 * playback, baked frames and projected subtitle fragments use the same words. */
export function captionsAfterCuts(cues: CaptionCue[], cuts: SourceRange[]): CaptionCue[] {
	return cues.flatMap((visible) => {
		// Anchor timed tracks to the same source regardless of which language is visible.
		const original = chooseVariant(visible, "original");
		const cue =
			original?.words?.length || original?.alternates?.some((track) => track.words?.length)
				? original
				: visible;
		const overlaps = cuts.filter((cut) => cut.startMs < cue.endMs && cut.endMs > cue.startMs);
		if (!overlaps.length) return [visible];
		const spans: SourceRange[] = [];
		let cursor = cue.startMs;
		for (const cut of overlaps) {
			if (cut.startMs > cursor) spans.push({ startMs: cursor, endMs: cut.startMs });
			cursor = Math.max(cursor, cut.endMs);
		}
		if (cursor < cue.endMs) spans.push({ startMs: cursor, endMs: cue.endMs });
		const trackWords = (track: Pick<CaptionCue, "text" | "words">) => {
			const words = normalizeCaptionWords({ ...cue, ...track, words: track.words });
			// Older captions may predate explicit token spacing.
			if (
				words.some((word) => word.leadingSpace) ||
				words.map((word) => word.text).join(" ") !== track.text
			)
				return words;
			return words.map((word, index) => ({ ...word, leadingSpace: index > 0 }));
		};
		// Assign each word once to its longest remaining interval. A midpoint
		// can fall entirely inside a cut. Ties go to the earlier fragment.
		const splitTrack = (track: Pick<CaptionCue, "text" | "words">) => {
			const tokens = trackWords(track);
			const groups = spans.map(() => [] as typeof tokens);
			for (const word of tokens) {
				let best = -1;
				let overlap = 0;
				for (const [i, span] of spans.entries()) {
					if (span.startMs >= word.endMs) break;
					const duration =
						Math.min(word.endMs, span.endMs) - Math.max(word.startMs, span.startMs);
					if (duration > overlap) {
						best = i;
						overlap = duration;
					}
				}
				if (best < 0) continue;
				const span = spans[best];
				groups[best].push({
					...word,
					startMs: Math.max(span.startMs, word.startMs),
					endMs: Math.min(span.endMs, word.endMs),
				});
			}
			return groups.map((words) => ({ words, text: captionWordsToText(words) }));
		};
		const active = cue.words?.length ? splitTrack(cue) : null;
		const untimed = active ? [] : partitionCaptionText(cue.text, spans);
		const alternates = cue.alternates
			?.filter((track) => track.words?.length)
			.map((track) => ({ track, parts: splitTrack(track) }));
		const fragments: CaptionCue[] = [];
		for (const [index, { startMs, endMs }] of spans.entries()) {
			const timedAlternates = alternates
				?.map(({ track, parts }) => ({ ...track, ...parts[index] }))
				.filter((track) => track.words.length > 0);
			const part = active ? active[index] : { text: untimed[index] };
			if (!active && !part.text && timedAlternates?.length) {
				part.text = nearestCaptionToken(untimed, index);
			}
			// A timed translation can speak in a gap in the original. Keep the source
			// silent and selectable instead of borrowing text or inventing timings.
			if (!part.text && !timedAlternates?.length) continue;
			fragments.push({
				...cue,
				...part,
				startMs,
				endMs,
				id: fragments.length ? `caption-${globalThis.crypto.randomUUID()}` : cue.id,
				...(timedAlternates && { alternates: timedAlternates }),
			});
		}
		// Only untimed translations need a text fallback. An empty timed fragment
		// means the translation has no words in that interval.
		for (const track of cue.alternates ?? []) {
			if (!fragments.length || track.words?.length) continue;
			const parts = partitionCaptionText(track.text, fragments);
			for (const [i, part] of fragments.entries()) {
				if (part.alternates?.some((alt) => alt.language === track.language)) continue;
				part.alternates?.push({
					language: track.language,
					text: parts[i] || nearestCaptionToken(parts, i),
				});
			}
		}
		if (cue !== visible && visible.language) {
			const language = visible.language;
			return fragments.map((part) => chooseVariant(part, language) ?? part);
		}
		return fragments;
	});
}
