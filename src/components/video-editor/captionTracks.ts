import { normalizeCaptionWordSpacing } from "./captionEditing";
import type { CaptionCue, CaptionCueWord, CaptionVariant } from "./types";

export function validTrack(language: unknown): language is string {
	if (typeof language !== "string" || language.length > 35) return false;
	if (language === "original") return true;
	try {
		return Intl.getCanonicalLocales(language)[0] === language;
	} catch {
		return false;
	}
}

export function variants(cue: CaptionCue): CaptionVariant[] {
	return [
		{
			language: cue.language ?? "original",
			text: cue.text,
			...(cue.words ? { words: cue.words } : {}),
		},
		...(cue.alternates ?? []),
	];
}

export function chooseVariant(cue: CaptionCue, language: string) {
	const tracks = variants(cue);
	const selected = tracks.find((track) => track.language === language);
	if (!selected) return null;
	if (tracks.length === 1) return cue;
	return {
		id: cue.id,
		...(cue.overlappingSystemSpeech && {
			overlappingSystemSpeech: cue.overlappingSystemSpeech,
		}),
		startMs: cue.startMs,
		endMs: cue.endMs,
		...selected,
		alternates: tracks.filter((track) => track !== selected),
	};
}

export function rescaleWordsIntoSpan(
	words: CaptionCueWord[],
	oldStartMs: number,
	oldEndMs: number,
	newStartMs: number,
	newEndMs: number,
): CaptionCueWord[] {
	const oldSpan = oldEndMs - oldStartMs;
	const newSpan = newEndMs - newStartMs;
	const factor = oldSpan > 0 ? newSpan / oldSpan : 0;

	let cursorMs = newStartMs;
	const rescaled: CaptionCueWord[] = [];

	words.forEach((word, index) => {
		const mappedStartMs =
			oldSpan > 0
				? newStartMs + (word.startMs - oldStartMs) * factor
				: newStartMs + (newSpan * index) / Math.max(1, words.length);
		const mappedEndMs =
			oldSpan > 0
				? newStartMs + (word.endMs - oldStartMs) * factor
				: newStartMs + (newSpan * (index + 1)) / Math.max(1, words.length);

		const latestEnd = newEndMs - (words.length - index - 1);
		const startMs = Math.min(latestEnd - 1, Math.max(cursorMs, Math.round(mappedStartMs)));
		const endMs = Math.min(latestEnd, Math.max(startMs + 1, Math.round(mappedEndMs)));
		cursorMs = endMs;

		rescaled.push({
			text: word.text,
			startMs,
			endMs,
			...(word.leadingSpace ? { leadingSpace: true } : {}),
		});
	});

	return normalizeCaptionWordSpacing(rescaled);
}

export function retimedAlternates(cue: CaptionCue, startMs: number, endMs: number) {
	if (!cue.alternates) return {};
	return {
		language: cue.language,
		alternates: cue.alternates.map((track) =>
			track.words?.length
				? {
						...track,
						words: rescaleWordsIntoSpan(
							track.words,
							cue.startMs,
							cue.endMs,
							startMs,
							endMs,
						),
					}
				: track,
		),
	};
}
