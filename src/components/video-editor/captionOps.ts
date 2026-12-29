import {
	captionWordsToText,
	normalizeCaptionWordSpacing,
	normalizeCaptionWords,
} from "./captionEditing";
import { rescaleWordsIntoSpan, retimedAlternates, variants } from "./captionTracks";
import type { CaptionCue, CaptionCueWord } from "./types";

export interface CaptionRetimeSpan {
	startMs: number;
	endMs: number;
}

function sortCaptionCues(cues: CaptionCue[]): CaptionCue[] {
	return [...cues].sort(
		(left, right) => left.startMs - right.startMs || left.endMs - right.endMs,
	);
}

function createCaptionCueId(): string {
	return `caption-${globalThis.crypto.randomUUID()}`;
}

/**
 * Build a new caption cue with a generated id. Word timings are intentionally
 * omitted — the renderer derives placeholder per-word timings from the text
 * until the user adds real ones.
 */
export function createCaptionCue(params: {
	startMs: number;
	endMs: number;
	text?: string;
}): CaptionCue {
	const startMs = Math.round(params.startMs);
	return {
		id: createCaptionCueId(),
		startMs,
		// Preserve the minimum-duration invariant (endMs > startMs) for every caller.
		endMs: Math.max(startMs + 1, Math.round(params.endMs)),
		text: params.text ?? "",
	};
}

/** Insert a cue and keep the list ordered, matching the other cue operations. */
export function addCue(cues: CaptionCue[], cue: CaptionCue): CaptionCue[] {
	return sortCaptionCues([...cues, cue]);
}

export function retimeCue(cues: CaptionCue[], id: string, span: CaptionRetimeSpan): CaptionCue[] {
	const sorted = sortCaptionCues(cues);
	const index = sorted.findIndex((cue) => cue.id === id);
	if (index < 0) {
		return cues;
	}

	const cue = sorted[index];
	const newStartMs = Math.max(0, Math.round(span.startMs));
	const requestedEndMs = Math.max(newStartMs + 1, Math.round(span.endMs));

	const words =
		Array.isArray(cue.words) && cue.words.length > 0 ? normalizeCaptionWords(cue) : [];
	// Each word needs a monotonic, non-overlapping range of at least 1ms, so the span must
	// be at least as long as the word count. A shorter span would force later words to pile
	// up and overlap/reorder, so widen the end to the minimum viable span in that case.
	const newEndMs = Math.max(
		requestedEndMs,
		newStartMs + words.length,
		...(cue.alternates ?? []).map((t) => newStartMs + (t.words?.length ?? 0)),
	);

	if (newStartMs === cue.startMs && newEndMs === cue.endMs) {
		return cues;
	}

	const nextWords =
		words.length > 0
			? rescaleWordsIntoSpan(words, cue.startMs, cue.endMs, newStartMs, newEndMs)
			: null;

	const nextCueValue: CaptionCue = {
		...(cue.overlappingSystemSpeech && {
			overlappingSystemSpeech: cue.overlappingSystemSpeech,
		}),
		...retimedAlternates(cue, newStartMs, newEndMs),
		id: cue.id,
		startMs: newStartMs,
		endMs: newEndMs,
		text: nextWords ? captionWordsToText(nextWords) : cue.text,
		...(nextWords ? { words: nextWords } : {}),
	};

	const nextCues = sorted.map((value, valueIndex) =>
		valueIndex === index ? nextCueValue : value,
	);
	return sortCaptionCues(nextCues);
}

export function canSplitCue(cue: CaptionCue) {
	return variants(cue).every(
		(track) =>
			normalizeCaptionWords({ ...cue, words: track.words, text: track.text }).length >= 2,
	);
}

export function compatibleCaptionTracks(left: CaptionCue, right: CaptionCue) {
	return (
		(left.language ?? "original") === (right.language ?? "original") &&
		(left.alternates?.length ?? 0) === (right.alternates?.length ?? 0) &&
		(left.alternates ?? []).every((track) =>
			right.alternates?.some((t) => t.language === track.language),
		)
	);
}

function nearestBoundary(words: CaptionCueWord[], atMs: number) {
	let splitIndex = 1;
	let nearestDistance = Number.POSITIVE_INFINITY;
	for (let candidate = 1; candidate < words.length; candidate += 1) {
		const boundaryMs = (words[candidate - 1].endMs + words[candidate].startMs) / 2;
		const distance = Math.abs(boundaryMs - atMs);
		if (distance < nearestDistance) {
			nearestDistance = distance;
			splitIndex = candidate;
		}
	}

	return splitIndex;
}

export function splitCue(cues: CaptionCue[], id: string, atMs: number): CaptionCue[] {
	const sorted = sortCaptionCues(cues);
	const index = sorted.findIndex((cue) => cue.id === id);
	if (index < 0) {
		return cues;
	}

	const cue = sorted[index];
	const words = normalizeCaptionWords(cue);
	if (words.length < 2) {
		return cues;
	}

	const splitIndex = nearestBoundary(words, atMs);
	const leftWords = normalizeCaptionWordSpacing(words.slice(0, splitIndex));
	const rightWords = normalizeCaptionWordSpacing(words.slice(splitIndex));

	const leftCue: CaptionCue = {
		...(cue.overlappingSystemSpeech && {
			overlappingSystemSpeech: cue.overlappingSystemSpeech,
		}),
		id: cue.id,
		startMs: cue.startMs,
		endMs: leftWords[leftWords.length - 1].endMs,
		text: captionWordsToText(leftWords),
		words: leftWords,
	};
	const rightCue: CaptionCue = {
		...(cue.overlappingSystemSpeech && {
			overlappingSystemSpeech: cue.overlappingSystemSpeech,
		}),
		id: createCaptionCueId(),
		startMs: rightWords[0].startMs,
		endMs: cue.endMs,
		text: captionWordsToText(rightWords),
		words: rightWords,
	};

	// Alternate languages need not have the same word count. Split each at its
	// nearest word boundary rather than copying active word timing across languages.
	if (cue.alternates) {
		leftCue.language = rightCue.language = cue.language;
		leftCue.alternates = [];
		rightCue.alternates = [];
		for (const track of cue.alternates) {
			const tokens = normalizeCaptionWords({
				id,
				startMs: cue.startMs,
				endMs: cue.endMs,
				...track,
			});
			if (tokens.length < 2) return cues;
			const split = track.words?.length
				? nearestBoundary(tokens, (leftCue.endMs + rightCue.startMs) / 2)
				: Math.min(
						tokens.length - 1,
						Math.max(1, Math.round((splitIndex * tokens.length) / words.length)),
					);
			const part = (target: CaptionCue, subset: CaptionCueWord[]) => {
				// Clip boundary-crossing words to their new cue. If a word falls
				// entirely outside it, keep the text without inventing its timing.
				const words = normalizeCaptionWordSpacing(subset).map((word) => ({
					...word,
					startMs: Math.max(target.startMs, word.startMs),
					endMs: Math.min(target.endMs, word.endMs),
				}));
				return {
					language: track.language,
					text: captionWordsToText(words),
					...(track.words?.length && words.every((word) => word.startMs < word.endMs)
						? { words }
						: {}),
				};
			};
			leftCue.alternates.push(part(leftCue, tokens.slice(0, split)));
			rightCue.alternates.push(part(rightCue, tokens.slice(split)));
		}
	}
	const nextCues = sorted.flatMap((value, valueIndex) =>
		valueIndex === index ? [leftCue, rightCue] : [value],
	);
	return sortCaptionCues(nextCues);
}

export function mergeCues(cues: CaptionCue[], idA: string, idB: string): CaptionCue[] {
	const sorted = sortCaptionCues(cues);
	const indexA = sorted.findIndex((cue) => cue.id === idA);
	const indexB = sorted.findIndex((cue) => cue.id === idB);
	if (indexA < 0 || indexB < 0 || Math.abs(indexA - indexB) !== 1) {
		return cues;
	}

	const leftIndex = Math.min(indexA, indexB);
	const left = sorted[leftIndex];
	const right = sorted[leftIndex + 1];
	const mergedWords = normalizeCaptionWordSpacing([
		...normalizeCaptionWords(left),
		...normalizeCaptionWords(right),
	]);

	// Both halves of a split can carry the same recording-time spans.
	const overlappingSystemSpeech = [
		...(left.overlappingSystemSpeech ?? []),
		...(right.overlappingSystemSpeech ?? []),
	]
		.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
		.filter(
			(span, index, all) =>
				!index ||
				span.startMs !== all[index - 1].startMs ||
				span.endMs !== all[index - 1].endMs,
		);
	const mergedCue: CaptionCue = {
		...(overlappingSystemSpeech.length && { overlappingSystemSpeech }),
		id: left.id,
		startMs: left.startMs,
		endMs: right.endMs,
		text: captionWordsToText(mergedWords),
		words: mergedWords,
	};

	if (!compatibleCaptionTracks(left, right)) return cues;
	if (left.alternates || right.alternates) {
		mergedCue.language = left.language;
		mergedCue.alternates = [];
		for (const track of left.alternates ?? []) {
			const matching = right.alternates?.find((t) => t.language === track.language);
			if (!matching) return cues;
			mergedCue.alternates.push({
				language: track.language,
				text: track.text + " " + matching.text,
				...(track.words && matching.words
					? { words: normalizeCaptionWordSpacing([...track.words, ...matching.words]) }
					: {}),
			});
		}
	}
	const nextCues = sorted.flatMap((value, valueIndex) => {
		if (valueIndex === leftIndex) {
			return [mergedCue];
		}
		if (valueIndex === leftIndex + 1) {
			return [];
		}
		return [value];
	});
	return sortCaptionCues(nextCues);
}

export function deleteCue(cues: CaptionCue[], id: string): CaptionCue[] {
	const next = cues.filter((cue) => cue.id !== id);
	return next.length === cues.length ? cues : sortCaptionCues(next);
}
