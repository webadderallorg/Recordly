import { describe, expect, it } from "vitest";
import { mergeCaptionSources } from "../../../electron/ipc/captions/mergeSources";
import { projectCaptionCues } from "./captionTimeline";
import { chooseVariant } from "./captionTracks";
import { rippleRegionAnchors, rippleRegions } from "./clipSequence";
import { normalizeProjectCaptions } from "./projectCaptionsNormalization";
import {
	applySourceCuts,
	audioSettingsAfterCuts,
	captionsAfterCuts,
	fillerTerms,
	planDeadAirCuts,
	planFillerCuts,
} from "./speechTidy";
import { type CaptionCue, type ClipRegion, getClipSourceEndMs } from "./types";

const ids = () => {
	let next = 0;
	return () => `new-${next++}`;
};

const clip = (
	overrides: Partial<ClipRegion> & Pick<ClipRegion, "id" | "startMs" | "endMs">,
): ClipRegion => ({
	speed: 1,
	...overrides,
});

describe("planDeadAirCuts", () => {
	it("shortens only pauses at least one second and keeps 250 ms around the cut", () => {
		expect(
			planDeadAirCuts(
				[
					{ startMs: 0, endMs: 900 },
					{ startMs: 2_000, endMs: 4_000 },
					{ startMs: 5_000, endMs: Number.POSITIVE_INFINITY },
				],
				6500,
			),
		).toEqual([
			{ startMs: 2_125, endMs: 3_875 },
			{ startMs: 5_125, endMs: 6375 },
		]);
	});
});

describe("planFillerCuts", () => {
	it("matches listed fillers ignoring case and punctuation, and skips cues without words", () => {
		const cues: CaptionCue[] = [
			{
				id: "a",
				startMs: 0,
				endMs: 3_000,
				text: "Um, I think like so",
				words: [
					{ text: "Um,", startMs: 0, endMs: 300 },
					{ text: "I", startMs: 300, endMs: 400 },
					{ text: "like", startMs: 400, endMs: 600 },
					{ text: "UH", startMs: 600, endMs: 800 },
				],
			},
			{ id: "b", startMs: 3_000, endMs: 4_000, text: "ah" },
		];
		expect(planFillerCuts(cues)).toEqual([
			{ startMs: 0, endMs: 300 },
			{ startMs: 600, endMs: 800 },
		]);
	});
});

describe("fillerTerms", () => {
	it("offers drawn-out and non-English hesitations the transcript contains", () => {
		const words = ["Umm,", "hmm.", "Äh", "えっと", "umbrella", "like", "嗯"].map(
			(text, index) => ({
				text,
				startMs: index * 100,
				endMs: index * 100 + 100,
			}),
		);
		const cues: CaptionCue[] = [{ id: "a", startMs: 0, endMs: 600, text: "", words }];
		expect(fillerTerms(cues)).toEqual([
			"um",
			"uh",
			"er",
			"ah",
			"umm",
			"hmm",
			"äh",
			"えっと",
			"嗯",
		]);
		expect(planFillerCuts(cues)).toHaveLength(5);
	});
});

describe("applySourceCuts", () => {
	it("returns the clips unchanged when there is nothing to cut", () => {
		const clips = [clip({ id: "c1", startMs: 0, endMs: 1_000 })];
		const result = applySourceCuts(clips, [], ids());
		expect(result.clips).toEqual([{ ...clips[0], sourceStartMs: 0 }]);
		expect(result.removedMs).toBe(0);
	});

	it("splits a clip around a cut, keeps the first id, and closes the gap", () => {
		const result = applySourceCuts(
			[clip({ id: "c1", startMs: 0, endMs: 3_000 })],
			[{ startMs: 1_000, endMs: 1_500 }],
			ids(),
		);
		expect(result.clips).toEqual([
			{ id: "c1", startMs: 0, endMs: 1_000, speed: 1, sourceStartMs: 0 },
			{ id: "new-0", startMs: 1_000, endMs: 2_500, speed: 1, sourceStartMs: 1_500 },
		]);
		expect(result.removedMs).toBe(500);
	});

	it("maps source cuts through clip speed", () => {
		// 2x clip: 2000 ms of source plays as 1000 ms on the timeline.
		const result = applySourceCuts(
			[clip({ id: "c1", startMs: 0, endMs: 1_000, speed: 2 })],
			[{ startMs: 500, endMs: 1_500 }],
			ids(),
		);
		expect(result.clips).toEqual([
			{ id: "c1", startMs: 0, endMs: 250, speed: 2, sourceStartMs: 0 },
			{ id: "new-0", startMs: 250, endMs: 500, speed: 2, sourceStartMs: 1_500 },
		]);
		expect(result.removedMs).toBe(500);
	});

	it("drops a clip that a cut covers entirely and ignores cuts outside every clip", () => {
		const result = applySourceCuts(
			[
				clip({ id: "c1", startMs: 0, endMs: 1_000 }),
				clip({ id: "c2", startMs: 1_000, endMs: 2_000, sourceStartMs: 5_000 }),
			],
			[
				{ startMs: 0, endMs: 1_000 },
				{ startMs: 9_000, endMs: 9_500 },
			],
			ids(),
		);
		expect(result.clips).toEqual([
			{ id: "c2", startMs: 0, endMs: 1_000, speed: 1, sourceStartMs: 5_000 },
		]);
		expect(result.removedMs).toBe(1_000);
	});
});

describe("region ripple after cuts", () => {
	const { before, clips, originalEndMs } = applySourceCuts(
		[clip({ id: "a", startMs: 0, endMs: 3500 })],
		[
			{ startMs: 1000, endMs: 1500 },
			{ startMs: 3000, endMs: 3500 },
		],
		ids(),
	);
	it("keeps mask clocks aligned when a cut splits an animation", () => {
		const mask = {
			id: "mask",
			startMs: 0,
			endMs: 3000,
			maskTrack: {
				offsetMs: 100,
				rate: 2,
				keys: [{ atMs: 0, dx: 0, dy: 0, width: 10, height: 10 }],
			},
		};
		expect(rippleRegions([mask], before, clips)).toMatchObject([
			{ startMs: 0, endMs: 1000, maskTrack: { offsetMs: 100 } },
			{ startMs: 1000, endMs: 2500, maskTrack: { offsetMs: 3100 } },
		]);
	});
	it("keeps the gap after the original footage even when its tail was cut", () => {
		expect(
			rippleRegionAnchors([{ startMs: 3900, endMs: 4500 }], before, clips, originalEndMs),
		).toEqual([{ startMs: 2900, endMs: 3500 }]);
	});
	it("splits source captions and subtitle text at filler cuts", () => {
		const cue = {
			id: "a",
			startMs: 0,
			endMs: 3000,
			text: "Yes um please",
			words: [
				{ text: "Yes", startMs: 0, endMs: 1000 },
				{ text: "um", startMs: 1000, endMs: 1500 },
				{ text: "please", startMs: 1500, endMs: 3000 },
			],
		};
		const cues = captionsAfterCuts([cue], planFillerCuts([cue]));
		expect(cues).toMatchObject([
			{ id: "a", text: "Yes", endMs: 1000, words: [{ text: "Yes" }] },
			{ text: "please", startMs: 1500, words: [{ text: "please" }] },
		]);
		expect(projectCaptionCues(cues, clips).map((c) => c.text)).toEqual(["Yes", "please"]);
		expect(captionsAfterCuts([cue], [{ startMs: 0, endMs: 3000 }])).toEqual([]);
	});

	it("drops regions inside a cut and shrinks regions that cross it", () => {
		expect(
			rippleRegions(
				[
					{ id: "inside", startMs: 1_100, endMs: 1_400 },
					{ id: "across", startMs: 800, endMs: 2_000 },
					{ id: "after", startMs: 2_000, endMs: 2_500 },
				],
				before,
				clips,
			),
		).toEqual([
			{ id: "across", startMs: 800, endMs: 1_500 },
			{ id: "after", startMs: 1_500, endMs: 2_000 },
		]);
	});

	it("moves audio anchors but keeps their duration", () => {
		expect(
			rippleRegionAnchors(
				[{ id: "audio", startMs: 2_000, endMs: 2_600 }],
				before,
				clips,
				originalEndMs,
			),
		).toEqual([{ id: "audio", startMs: 1_500, endMs: 2_100 }]);
	});
});

it("keeps exact source boundaries after a fractional speed cut", () => {
	const result = applySourceCuts(
		[{ id: "a", speed: 0.75, startMs: 0, endMs: 2667, sourceStartMs: 0, sourceMaxMs: 2000 }],
		[{ startMs: 0, endMs: 301 }],
		ids(),
	);
	expect(result.clips[0]).toMatchObject({ sourceStartMs: 301, endMs: 2265 });
	expect(getClipSourceEndMs(result.clips[0])).toBe(2000);
});
it("copies muted track overrides to all pieces and removes discarded clips", () => {
	const clips = [
		clip({ id: "a", startMs: 0, endMs: 3000 }),
		clip({ id: "b", startMs: 3000, endMs: 4000 }),
	];
	const result = applySourceCuts(
		clips,
		[
			{ startMs: 1000, endMs: 1500 },
			{ startMs: 3000, endMs: 4000 },
		],
		ids(),
	);
	const mix = { system: { volume: 0, normalize: true } };
	const updated = audioSettingsAfterCuts({ a: mix, b: mix }, result);
	expect(updated).toEqual({ a: mix, "new-0": mix });
	expect(updated.a.system).not.toBe(updated["new-0"].system);
});

it("preserves overlapping system speech in filler planning after reopening a project", () => {
	const mic = {
		id: "m",
		text: "um uh",
		startMs: 1000,
		endMs: 3000,
		words: [
			{ text: "um", startMs: 1000, endMs: 1500 },
			{ text: "uh", startMs: 2500, endMs: 3000 },
		],
	};
	const system = { id: "s", text: "Hello", startMs: 1000, endMs: 1600 };
	for (const words of [undefined, [{ text: "Hello", startMs: 1000, endMs: 1600 }]]) {
		const autoCaptions = mergeCaptionSources([mic], [{ ...system, words }]);
		const { normalizedAutoCaptions } = normalizeProjectCaptions({ autoCaptions });
		expect(planFillerCuts(normalizedAutoCaptions)).toEqual([{ startMs: 2500, endMs: 3000 }]);
	}
});
it("projects only the spoken words on each side of dead air", () => {
	const cue = {
		id: "a",
		startMs: 0,
		endMs: 4000,
		text: "Yes please",
		words: [
			{ text: "Yes", startMs: 0, endMs: 1000 },
			{ text: "please", startMs: 3000, endMs: 4000 },
		],
	};
	const result = applySourceCuts(
		[clip({ id: "a", startMs: 0, endMs: 4000 })],
		planDeadAirCuts([{ startMs: 1000, endMs: 3000 }], 4000),
		ids(),
	);
	expect(
		projectCaptionCues(captionsAfterCuts([cue], result.cuts), result.clips).map((c) => c.text),
	).toEqual(["Yes", "please"]);
});

it("preserves untimed alternate text when the translation would fall inside a long pause", () => {
	const cue = {
		id: "a",
		startMs: 0,
		endMs: 6000,
		text: "Yes please",
		language: "original",
		words: [
			{ text: "Yes", startMs: 0, endMs: 1000 },
			{ text: "please", startMs: 5000, endMs: 6000 },
		],
		alternates: [
			{ language: "de", text: "Ja bitte" },
			{ language: "ja", text: "お願いします" },
		],
	};
	const parts = captionsAfterCuts([cue], planDeadAirCuts([{ startMs: 1000, endMs: 5000 }], 6000));
	expect(parts.map((part) => part.text)).toEqual(["Yes", "please"]);
	expect(parts.map((part) => part.alternates?.[0])).toEqual([
		{ language: "de", text: "Ja" },
		{ language: "de", text: "bitte" },
	]);
	const active = chooseVariant(cue, "ja");
	if (!active) throw new Error("Missing Japanese translation");
	const split = captionsAfterCuts([active], [{ startMs: 1125, endMs: 4875 }]);
	expect(split.map((part) => part.language)).toEqual(["ja", "ja"]);
	expect(split.map((part) => part.text)).toEqual(["お願いします", "お願いします"]);
	expect(split.map((part) => chooseVariant(part, "original")?.text)).toEqual(["Yes", "please"]);
	expect(parts.map((part) => chooseVariant(part, "ja")?.text)).toEqual([
		"お願いします",
		"お願いします",
	]);
});

it("preserves a short trailing pause and measures longer ones on the source clock", () => {
	const trailing = [{ startMs: 5000, endMs: Infinity }];
	expect(planDeadAirCuts(trailing, 5750)).toEqual([]);
	expect(planDeadAirCuts(trailing, 6000)).toEqual([{ startMs: 5125, endMs: 5875 }]);
});
it("uses only timed original words for filler cuts regardless of the visible language", () => {
	const translated = {
		id: "t",
		language: "de",
		startMs: 0,
		endMs: 2000,
		text: "um zwei",
		words: [
			{ text: "um", startMs: 0, endMs: 500 },
			{ text: "zwei", startMs: 1000, endMs: 1500 },
		],
	};
	const original = {
		language: "original",
		text: "at uh",
		words: [
			{ text: "at", startMs: 0, endMs: 500 },
			{ text: "uh", startMs: 900, endMs: 1400 },
		],
	};
	expect(planFillerCuts([translated])).toEqual([]);
	expect(
		planFillerCuts([{ ...translated, alternates: [{ language: "original", text: "at two" }] }]),
	).toEqual([]);
	expect(planFillerCuts([{ ...translated, alternates: [original] }])).toEqual([
		{ startMs: 900, endMs: 1400 },
	]);
});
it("uses every untimed token once and never manufactures word timings", () => {
	const cue = { id: "a", startMs: 0, endMs: 6000, text: "Yes please" };
	const result = applySourceCuts(
		[clip({ id: "a", startMs: 0, endMs: 6000 })],
		planDeadAirCuts([{ startMs: 1000, endMs: 4000 }], 6000),
		ids(),
	);
	const parts = captionsAfterCuts([cue], result.cuts);
	expect(projectCaptionCues(parts, result.clips).map((c) => c.text)).toEqual(["Yes", "please"]);
	expect(parts.every((part) => !part.words)).toBe(true);
	expect(captionsAfterCuts([{ ...cue, text: "Hello" }], result.cuts)).toEqual([
		{ ...cue, text: "Hello", startMs: 3875 },
	]);
});
it("keeps original word times when splitting an active untimed translation", () => {
	const cue = {
		id: "a",
		startMs: 0,
		endMs: 6000,
		text: "Ja bitte",
		language: "de",
		alternates: [
			{
				language: "original",
				text: "Yes please",
				words: [
					{ text: "Yes", startMs: 0, endMs: 1000 },
					{ text: "please", startMs: 5000, endMs: 6000 },
				],
			},
		],
	};
	const parts = captionsAfterCuts([cue], [{ startMs: 1125, endMs: 4875 }]);
	expect(parts.map((part) => part.text)).toEqual(["Ja", "bitte"]);
	expect(parts.map((part) => chooseVariant(part, "original")?.words?.[0].startMs)).toEqual([
		0, 5000,
	]);
});

it("only matches entire tokens with optional surrounding punctuation", () => {
	const text = "uh2 u-h 你好um «UM»";
	const words = text
		.split(" ")
		.map((word, i) => ({ text: word, startMs: i * 100, endMs: (i + 1) * 100 }));
	expect(planFillerCuts([{ id: "cue", startMs: 0, endMs: 400, text, words }])).toEqual([
		{ startMs: 300, endMs: 400 },
	]);
});

it("keeps a timed translation only on its own side of a filler cut", () => {
	const word = { text: "Bitte", startMs: 1500, endMs: 3000 };
	const cue: CaptionCue = {
		id: "a",
		startMs: 0,
		endMs: 3000,
		text: "Yes um please",
		language: "original",
		words: [
			{ text: "Yes", startMs: 0, endMs: 1000 },
			{ text: "um", startMs: 1000, endMs: 1500 },
			{ text: "please", startMs: 1500, endMs: 3000 },
		],
		alternates: [{ language: "de", text: "Bitte", words: [word] }],
	};
	const cuts = planFillerCuts([cue]);
	const parts = captionsAfterCuts([cue], cuts);
	expect(chooseVariant(parts[0], "de")).toBeNull();
	expect(chooseVariant(parts[1], "de")).toMatchObject({ text: "Bitte", words: [word] });
	const translated = chooseVariant(cue, "de");
	if (!translated) throw new Error("Missing German translation");
	const active = captionsAfterCuts([translated], cuts);
	expect(active.map((part) => part.text)).toEqual(["Yes", "Bitte"]);
	expect(active.map((part) => chooseVariant(part, "original")?.text)).toEqual(["Yes", "please"]);
});

it("retains timed translations on both sides of a pause with an indivisible untimed source", () => {
	const words = [
		{ text: "Bis", startMs: 0, endMs: 1000 },
		{ text: "später", startMs: 3000, endMs: 4000 },
	];
	const source: CaptionCue = {
		id: "a",
		startMs: 0,
		endMs: 4000,
		language: "original",
		text: "Later",
		alternates: [{ language: "de", text: "Bis später", words }],
	};
	const cuts = planDeadAirCuts([{ startMs: 1000, endMs: 3000 }], 4000);
	for (const language of ["original", "de"]) {
		const visible = chooseVariant(source, language);
		if (!visible) throw new Error("Missing caption variant");
		const parts = captionsAfterCuts([visible], cuts);
		expect(parts.map((part) => part.language)).toEqual([language, language]);
		expect(parts.map((part) => chooseVariant(part, "de"))).toMatchObject(
			words.map((word) => ({ text: word.text, words: [word] })),
		);
		for (const part of parts) {
			const original = chooseVariant(part, "original");
			expect(original?.text).toBe("Later");
			expect(original?.words).toBeUndefined();
		}
	}
});

it("keeps timed words without replaying a shorter untimed sentence across two pauses", () => {
	const words = ["Wir", "sind", "bereit"].map((text, i) => ({
		text,
		startMs: i * 3000,
		endMs: i * 3000 + 1000,
	}));
	const cuts = planDeadAirCuts(
		[
			{ startMs: 1000, endMs: 3000 },
			{ startMs: 4000, endMs: 6000 },
		],
		7000,
	);
	for (const language of ["de", "original"]) {
		const untimedLanguage = language === "original" ? "en" : "original";
		const source: CaptionCue = {
			id: "cue",
			startMs: 0,
			endMs: 7000,
			language,
			text: "Wir sind bereit",
			words,
			alternates: [{ language: untimedLanguage, text: "We're ready" }],
		};
		for (const selected of [language, untimedLanguage]) {
			const visible = chooseVariant(source, selected);
			if (!visible) throw new Error("Missing caption variant");
			const parts = captionsAfterCuts([visible], cuts);
			expect(parts.map((part) => part.language)).toEqual([selected, selected, selected]);
			expect(parts.map((part) => chooseVariant(part, language)?.text)).toEqual([
				"Wir",
				"sind",
				"bereit",
			]);
			expect(parts.map((part) => chooseVariant(part, untimedLanguage)?.text)).toEqual([
				"We're",
				"ready",
				"ready",
			]);
		}
	}
});

it("retains every timed translation across a silent original fragment after reopening", () => {
	const first = { text: "We're", startMs: 0, endMs: 1000 };
	const last = { text: "ready", startMs: 6000, endMs: 7000 };
	const middle = { text: "sind", startMs: 3000, endMs: 4000 };
	const other = { text: "sommes", startMs: 3100, endMs: 3900 };
	const source: CaptionCue = {
		id: "cue",
		startMs: 0,
		endMs: 7000,
		language: "original",
		text: "We're ready",
		words: [first, last],
		alternates: [
			{
				language: "de",
				text: "Wir sind bereit",
				words: [{ ...first, text: "Wir" }, middle, { ...last, text: "bereit" }],
			},
			{
				language: "fr",
				text: "Nous sommes prêts",
				words: [{ ...first, text: "Nous" }, other, { ...last, text: "prêts" }],
			},
		],
	};
	const cuts = planDeadAirCuts(
		[
			{ startMs: 1000, endMs: 3000 },
			{ startMs: 4000, endMs: 6000 },
		],
		7000,
	);
	for (const language of ["original", "de", "fr"]) {
		const visible = chooseVariant(source, language);
		if (!visible) throw new Error("Missing caption variant");
		const autoCaptions = captionsAfterCuts([visible], cuts);
		const { normalizedAutoCaptions } = normalizeProjectCaptions({ autoCaptions });
		for (const parts of [autoCaptions, normalizedAutoCaptions]) {
			expect(parts.map((part) => part.language)).toEqual([language, language, language]);
			expect(parts.map((part) => chooseVariant(part, "original")?.text)).toEqual([
				"We're",
				"",
				"ready",
			]);
			expect(chooseVariant(parts[1], "original")?.words ?? []).toEqual([]);
			expect(chooseVariant(parts[1], "de")).toMatchObject({ text: "sind", words: [middle] });
			expect(chooseVariant(parts[1], "fr")).toMatchObject({ text: "sommes", words: [other] });
		}
	}
});

it("keeps a word once on the longer audible side of a cut in each language", () => {
	const cue = {
		id: "a",
		language: "original",
		text: "hello",
		startMs: 0,
		endMs: 1000,
		words: [{ text: "hello", startMs: 0, endMs: 900 }],
		alternates: [
			{
				language: "de",
				text: "hallo",
				words: [{ text: "hallo", startMs: 100, endMs: 1000 }],
			},
		],
	};
	const result = captionsAfterCuts([cue], [{ startMs: 350, endMs: 650 }]);
	expect(result).toHaveLength(2);
	expect(result[0].words).toMatchObject([{ text: "hello", startMs: 0, endMs: 350 }]);
	expect(result[1].text).toBe("");
	expect(result[1].alternates?.[0].words).toMatchObject([
		{ text: "hallo", startMs: 650, endMs: 1000 },
	]);
	expect(captionsAfterCuts([cue], [{ startMs: 0, endMs: 1000 }])).toEqual([]);
});
