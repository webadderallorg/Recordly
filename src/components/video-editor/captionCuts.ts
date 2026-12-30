import {
	captionWordsToText,
	distributeCaptionTokens,
	normalizeCaptionWords,
} from "./captionEditing";
import { chooseVariant } from "./captionTracks";
import type { CaptionCue } from "./types";

type SourceRange = { startMs: number; endMs: number };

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
			// A track must remain selectable even when it is silent in this span.
			const timedAlternates = alternates?.map(({ track, parts }) => {
				const { text, words } = parts[index];
				return { language: track.language, text, ...(words.length ? { words } : {}) };
			});
			const hasTranslation = timedAlternates?.some((track) => track.text);
			const part = active ? active[index] : { text: untimed[index] };
			if (!active && !part.text && hasTranslation) {
				part.text = nearestCaptionToken(untimed, index);
			}
			// A timed translation can speak in a gap in the original. Keep the source
			// silent and selectable instead of borrowing text or inventing timings.
			if (!part.text && !hasTranslation) continue;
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
