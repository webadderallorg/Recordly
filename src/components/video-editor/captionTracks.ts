import type { CaptionCue, CaptionVariant } from "./types";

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
		startMs: cue.startMs,
		endMs: cue.endMs,
		...selected,
		alternates: tracks.filter((track) => track !== selected),
	};
}

export function retimedAlternates(cue: CaptionCue) {
	if (!cue.alternates) return {};
	return {
		language: cue.language,
		alternates: cue.alternates.map(({ language, text }) => ({ language, text })),
	};
}
