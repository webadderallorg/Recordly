import { describe, expect, it } from "vitest";
import { captionsAfterCuts } from "./captionCuts";
import { chooseVariant } from "./captionTracks";
import { normalizeProjectCaptions } from "./projectCaptionsNormalization";
import type { CaptionCue } from "./types";

const cue: CaptionCue = {
	id: "speech",
	startMs: 0,
	endMs: 3000,
	language: "original",
	text: "start",
	words: [{ text: "start", startMs: 100, endMs: 500 }],
	alternates: [
		{
			language: "fr",
			text: "suite",
			words: [{ text: "suite", startMs: 2400, endMs: 2900 }],
		},
	],
};
const cuts = [
	{ startMs: 500, endMs: 1000 },
	{ startMs: 2000, endMs: 2400 },
];

describe("caption languages after cuts", () => {
	it.each(["original", "fr"])("keeps silent tracks when editing in %s", (language) => {
		const fragments = captionsAfterCuts([chooseVariant(cue, language)!], cuts);
		expect(fragments.map((part) => part.language)).toEqual([language, language]);
		const { normalizedAutoCaptions } = normalizeProjectCaptions({ autoCaptions: fragments });
		for (const parts of [fragments, normalizedAutoCaptions]) {
			expect(parts.map((part) => part.startMs)).toEqual([0, 2400]);
			const originals = parts.map((part) => chooseVariant(part, "original"));
			const translations = parts.map((part) => chooseVariant(part, "fr"));
			expect(originals.map((part) => part?.text)).toEqual(["start", ""]);
			expect(translations.map((part) => part?.text)).toEqual(["", "suite"]);
			expect(translations[0]?.words?.length ?? 0).toBe(0);
			expect(translations[1]?.words).toMatchObject(cue.alternates?.[0].words);
		}
	});

	it("discards saved fragments with no speech in any language", () => {
		const blank = { ...cue, words: [], text: "", alternates: [{ language: "fr", text: " " }] };
		expect(normalizeProjectCaptions({ autoCaptions: [blank] }).normalizedAutoCaptions).toEqual(
			[],
		);
	});
});
