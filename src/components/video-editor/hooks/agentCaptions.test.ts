import { expect, it, vi } from "vitest";
import { mergeCues, retimeCue, splitCue } from "../captionOps";
import { normalizeProjectCaptions } from "../projectCaptionsNormalization";
import { agentCaptions } from "./agentCaptions";

function fixture() {
	const clip = { id: "clip", startMs: 0, endMs: 1000, sourceStartMs: 3000, speed: 2 };
	return {
		t: {
			clipRegions: [clip, { ...clip, id: "repeat", startMs: 1000, endMs: 2000 }],
			autoCaptions: [
				{
					id: "a",
					startMs: 3000,
					endMs: 4000,
					text: "hi",
					words: [{ text: "hi", startMs: 3000, endMs: 4000 }],
				},
				{ id: "cut", startMs: 0, endMs: 500, text: "gone" },
			],
			autoCaptionSettings: { enabled: true, fontSize: 44 },
			setAutoCaptionSettings: vi.fn(),
			setAutoCaptions: vi.fn(),
			setSelectedCaptionId: vi.fn(),
		},
		autoCaptionController: {
			getTranscriptionStatus: () => ({ status: "idle" }),
			startAgentTranscription: vi.fn(),
		},
		revision: "rev",
		current: { current: "rev" },
	} as unknown as Parameters<typeof agentCaptions>[0];
}
it("projects repeated footage for paginated reads and subtitle export", () => {
	const input = fixture();
	expect(
		agentCaptions(input, { action: "captions", op: "read", offset: 1, limit: 1 }),
	).toMatchObject({ count: 2, cues: [{ id: "a", startMs: 1000, endMs: 1500, text: "hi" }] });
	expect(agentCaptions(input, { action: "captions", op: "export", format: "vtt" })).toEqual({
		count: 2,
		subtitle:
			"WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nhi\n\n00:00:01.000 --> 00:00:01.500\nhi",
	});
});
it("maps new cues into source time, drops changed word timing and applies preset overrides", () => {
	const input = fixture();
	agentCaptions(input, {
		action: "captions",
		op: "edit",
		add: [{ startMs: 1500, endMs: 1750, text: "there" }],
		updates: [{ id: "a", text: "hello" }],
		removeIds: ["cut"],
		settings: { style: "karaoke", textColor: "#DEADBE" },
	});
	expect(input.t.setAutoCaptions).toHaveBeenCalledWith([
		{ id: "a", startMs: 3000, endMs: 4000, text: "hello" },
		{ id: expect.any(String), text: "there", startMs: 4000, endMs: 4500 },
	]);
	expect(input.t.setAutoCaptionSettings).toHaveBeenCalledWith(
		expect.objectContaining({
			fontSize: 44,
			style: "karaoke",
			animationStyle: "pop",
			textColor: "#DEADBE",
		}),
	);
});
it("rejects an entire batch on duplicate IDs or cross-cut additions and protects existing captions", () => {
	const input = fixture();
	for (const edit of [
		{ removeIds: ["a", "a"] },
		{ add: [{ text: "invalid", startMs: 900, endMs: 1100 }] },
	]) {
		expect(
			agentCaptions(input, {
				action: "captions",
				op: "edit",
				settings: { enabled: false },
				...edit,
			}),
		).toHaveProperty("error");
	}
	expect(input.t.setAutoCaptions).not.toHaveBeenCalled();
	expect(input.t.setAutoCaptionSettings).not.toHaveBeenCalled();
	expect(
		agentCaptions(input, { action: "captions", op: "transcribe", replaceExisting: false }),
	).toHaveProperty("error");
	expect(input.autoCaptionController.startAgentTranscription).not.toHaveBeenCalled();
});

it("retimes a repeated occurrence against its own clip and clears stale word timestamps", () => {
	const input = fixture();
	const update = { id: "a", timing: { clipId: "repeat", startMs: 1200, endMs: 1450 } };
	agentCaptions(input, { action: "captions", op: "edit", updates: [update] });
	expect(input.t.setAutoCaptions).toHaveBeenCalledWith([
		expect.objectContaining({ id: "cut" }),
		{ id: "a", text: "hi", startMs: 3400, endMs: 3900 },
	]);
});

it("stages translations without touching original text, persists both tracks and restores word timing", () => {
	const input = fixture();
	const original = input.t.autoCaptions[0];
	input.t.setAutoCaptions = (value) => {
		if (Array.isArray(value)) input.t.autoCaptions = value;
	};
	expect(
		agentCaptions(input, {
			action: "captions",
			op: "translate",
			language: "es",
			translations: [{ id: "a", text: "hola" }],
		}),
	).toMatchObject({ translated: 1, missing: 0 });
	expect(input.t.autoCaptions[0].text).toBe("hi");
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "es" }),
	).toMatchObject({ activated: true });
	expect(input.t.autoCaptions[0].text).toBe("hola");
	expect(input.t.autoCaptions[0].words).toBeUndefined();
	input.t.autoCaptions = normalizeProjectCaptions(
		JSON.parse(JSON.stringify({ autoCaptions: input.t.autoCaptions })),
	).normalizedAutoCaptions;
	expect(
		agentCaptions(input, {
			action: "captions",
			op: "read",
			track: "original",
			offset: 0,
			limit: 1,
		}),
	).toMatchObject({ cues: [{ text: "hi", activeLanguage: "es" }] });
	expect(agentCaptions(input, { action: "captions", op: "export", format: "srt" })).toMatchObject(
		{ subtitle: expect.stringContaining("hola") },
	);
	agentCaptions(input, { action: "captions", op: "switch_track", language: "original" });
	expect(input.t.autoCaptions[0]).toMatchObject(original);
	expect(input.t.autoCaptions[1].text).toBe("gone");
});
it("refuses incomplete language selection and overwriting the original via translations", () => {
	const input = fixture();
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "es" }),
	).toHaveProperty("error");
	expect(
		agentCaptions(input, {
			action: "captions",
			op: "translate",
			language: "original",
			translations: [{ id: "a", text: "hola" }],
		}),
	).toHaveProperty("error");
	expect(input.t.setAutoCaptions).not.toHaveBeenCalled();
});
it("intersects projected speech gaps with measured silence and leaves a pause on each side", () => {
	const input = fixture();
	const options = { action: "captions", op: "suggest_cuts", minGapMs: 300, padMs: 50 } as const;
	expect(agentCaptions(input, options)).toMatchObject({
		count: 2,
		cuts: [
			{ startMs: 550, endMs: 950 },
			{ startMs: 1550, endMs: 1950 },
		],
	});
	expect(
		agentCaptions(input, {
			...options,
			audio: { durationMs: 2000, silence: [{ startMs: 100, endMs: 850 }] },
		}),
	).toMatchObject({ count: 1, cuts: [{ startMs: 550, endMs: 800 }], suggestedSavingsMs: 250 });
	expect(
		agentCaptions(input, { ...options, audio: { durationMs: 7000, silence: [] } }),
	).toHaveProperty("error");
	input.t.autoCaptions = [];
	expect(agentCaptions(input, options)).toHaveProperty("error");
	expect(
		agentCaptions(input, {
			...options,
			audio: { durationMs: 2000, silence: [{ startMs: 100, endMs: 850 }] },
		}),
	).toMatchObject({ evidence: "audio_silence", count: 1 });
	expect(input.t.setAutoCaptions).not.toHaveBeenCalled();
});

it("keeps both languages through supported timeline splits, merges and retiming", () => {
	const source = [
		{
			id: "a",
			text: "buenos días",
			startMs: 0,
			endMs: 1000,
			language: "es",
			alternates: [{ language: "original", text: "good morning" }],
		},
	];
	const split = splitCue(source, "a", 500);
	expect(split.map((c) => c.alternates?.[0].text)).toEqual(["good", "morning"]);
	const merged = mergeCues(split, "a", split[1].id);
	expect(retimeCue(merged, "a", { startMs: 100, endMs: 1000 })[0].alternates).toEqual(
		source[0].alternates,
	);
});

it("finds pauses inside a timed cue and rejects overlapping audio intervals", () => {
	const input = fixture();
	input.t.autoCaptions = [
		{
			id: "two",
			text: "hi there",
			startMs: 3000,
			endMs: 5000,
			words: [
				{ text: "hi", startMs: 3000, endMs: 3200 },
				{ text: "there", startMs: 4800, endMs: 5000 },
			],
		},
	];
	const options = { action: "captions", op: "suggest_cuts", minGapMs: 400, padMs: 100 } as const;
	expect(agentCaptions(input, options)).toMatchObject({
		count: 2,
		cuts: [
			{ startMs: 200, endMs: 800 },
			{ startMs: 1200, endMs: 1800 },
		],
	});
	expect(
		agentCaptions(input, {
			...options,
			audio: {
				durationMs: 2000,
				silence: [
					{ startMs: 0, endMs: 900 },
					{ startMs: 320, endMs: 900 },
				],
			},
		}),
	).toHaveProperty("error");
});
it("reports status without demanding translations or treating missing speech as a cut", () => {
	const input = fixture();
	input.t.clipRegions[1].sourceStartMs = 6000;
	expect(
		agentCaptions(input, { action: "captions", op: "read", limit: 0, offset: 0, track: "es" }),
	).toMatchObject({ status: "idle", cues: [] });
	expect(
		agentCaptions(input, { action: "captions", op: "read", limit: 1, offset: 0, track: "es" }),
	).toHaveProperty("error");
	const request = { action: "captions", op: "suggest_cuts", minGapMs: 300, padMs: 50 } as const;
	expect(agentCaptions(input, request)).toMatchObject({ cuts: [{ clipId: "clip" }] });
	expect(
		agentCaptions(input, {
			...request,
			audio: { durationMs: 2000, silence: [{ startMs: 1000, endMs: 2000 }] },
		}),
	).toMatchObject({ cuts: [{ clipId: "repeat" }] });
});

it("does not demand translations for fragments that round to zero duration", () => {
	const input = fixture();
	input.t.autoCaptions.push({ id: "short", text: "brief", startMs: 3001, endMs: 3002 });
	input.t.setAutoCaptions = (value) => {
		if (Array.isArray(value)) input.t.autoCaptions = value;
	};
	expect(
		agentCaptions(input, {
			action: "captions",
			op: "translate",
			language: "es",
			translations: [{ id: "a", text: "hola" }],
		}),
	).toMatchObject({ missing: 0 });
	expect(
		agentCaptions(input, { action: "captions", op: "read", track: "es", limit: 10, offset: 0 }),
	).toMatchObject({ count: 2, cues: [{ id: "a" }, { id: "a" }] });
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "es" }),
	).toMatchObject({ activated: true });
});

it("omits silent originals from subtitles but keeps their timed translations selectable", () => {
	const input = fixture();
	input.t.autoCaptions = [
		{
			id: "a",
			startMs: 3000,
			endMs: 4000,
			text: "",
			language: "original",
			alternates: [
				{
					language: "de",
					text: "sind",
					words: [{ text: "sind", startMs: 3000, endMs: 4000 }],
				},
			],
		},
	];
	input.t.setAutoCaptions = (value) => {
		if (Array.isArray(value)) input.t.autoCaptions = value;
	};
	const exported = () =>
		agentCaptions(input, { action: "captions", op: "export", format: "srt" });
	expect(exported()).toEqual({ count: 0, subtitle: "" });
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "de" }),
	).toMatchObject({ activated: true });
	expect(exported()).toMatchObject({ count: 2, subtitle: expect.stringContaining("sind") });
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "original" }),
	).toMatchObject({ activated: true });
	expect(exported()).toEqual({ count: 0, subtitle: "" });

	expect(
		agentCaptions(input, { action: "captions", op: "read", offset: 0, limit: 10 }),
	).toMatchObject({
		count: 2,
		cues: [
			{ id: "a", text: "" },
			{ id: "a", text: "" },
		],
	});
	expect(
		agentCaptions(input, {
			action: "captions",
			op: "translate",
			language: "de",
			translations: [{ id: "a", text: "waren" }],
		}),
	).toMatchObject({ missing: 0 });
	input.t.autoCaptions = normalizeProjectCaptions({
		autoCaptions: input.t.autoCaptions,
	}).normalizedAutoCaptions;
	expect(exported()).toEqual({ count: 0, subtitle: "" });
	expect(
		agentCaptions(input, { action: "captions", op: "switch_track", language: "de" }),
	).toMatchObject({ activated: true });
	expect(exported()).toMatchObject({ count: 2, subtitle: expect.stringContaining("waren") });
});
