import { expect, it, vi } from "vitest";
import { rippleRegions } from "../clipSequence";
import { changeClipSpeed } from "../clipSpanChange";
import { groupMaskMatches, scanRecording, timelineMatches } from "./detection";
import { createAnnotation } from "./model";
import { activeMasks } from "./scene";

const input = {
	path: "/recording.mp4",
	crop: { x: 0, y: 0, width: 1, height: 1 },
	modes: ["sensitive" as const],
};
const box = { x: 0.2, y: 0.3, width: 0.2, height: 0.1, kind: "text" as const, key: "private" };
const clip = { id: "clip", startMs: 0, endMs: 12250, speed: 1 };
it("joins chunk boundaries and keeps gaps clear inside one mask block", async () => {
	const ranges: [number, number, boolean | undefined][] = [];
	const matches = await scanRecording(
		input,
		12250,
		[clip],
		new AbortController().signal,
		vi.fn(),
		async ({ startMs, endMs, more }) => {
			ranges.push([startMs, endMs, more]);
			return Array.from({ length: Math.ceil((endMs - startMs) / 100) }, (_, i) => {
				const timeMs = startMs + 100 * i;
				return {
					timeMs,
					boxes: (timeMs >= 4700 && timeMs < 5500) || timeMs >= 12000 ? [box] : [],
				};
			});
		},
	);
	expect(ranges).toEqual([
		[0, 5000, true],
		[5000, 10000, true],
		[10000, 12250, false],
	]);
	expect(matches.map((m) => [m.startMs, m.endMs])).toEqual([
		[4600, 5500],
		[11900, 12250],
	]);
	const block = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	expect([block.startMs, block.endMs]).toEqual([4600, 12250]);
	expect(activeMasks([block], 5000)).toHaveLength(1);
	expect(activeMasks([block], 7000)).toHaveLength(0);
	expect(activeMasks([block], 12000)).toHaveLength(1);
	expect(JSON.stringify(matches)).not.toContain("private");
});
it("maps duplicate footage to both edits at their respective playback rates", async () => {
	const matches = await scanRecording(
		input,
		1000,
		[
			{ ...clip, sourceStartMs: 400, endMs: 300, speed: 2 },
			{ ...clip, id: "repeat", startMs: 300, endMs: 900, sourceStartMs: 400 },
		],
		new AbortController().signal,
		vi.fn(),
		async () =>
			Array.from({ length: 10 }, (_, i) => ({
				timeMs: i * 100,
				boxes: [{ ...box, y: 0.1 + i * 0.02 }],
			})),
	);
	expect(matches.map((m) => [m.startMs, m.endMs])).toEqual([
		[0, 300],
		[300, 900],
	]);
	const block = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	expect(activeMasks([block], 100)[0].position.y).toBeCloseTo(
		activeMasks([block], 500)[0].position.y,
	);
});

it("scans inside short trims between grid samples without shifting neighboring samples", async () => {
	const sampled: number[] = [];
	const matches = await scanRecording(
		input,
		250,
		[
			{ ...clip, sourceStartMs: 50, endMs: 30 },
			{ ...clip, id: "short", sourceStartMs: 80, startMs: 30, endMs: 40 },
			{ ...clip, id: "regular", sourceStartMs: 100, startMs: 40, endMs: 190 },
		],
		new AbortController().signal,
		vi.fn(),
		async ({ startMs, endMs }) =>
			Array.from({ length: Math.ceil((endMs - startMs) / 100) }, (_, index) => {
				const timeMs = startMs + index * 100;
				sampled.push(timeMs);
				return { timeMs, boxes: timeMs === 65 || timeMs === 200 ? [box] : [] };
			}),
	);
	expect(sampled).toEqual([0, 65, 85, 100, 200]);
	expect(matches.map(({ previewMs, startMs, endMs }) => [previewMs, startMs, endMs])).toEqual([
		[65, 0, 30],
		[200, 40, 190],
	]);
});

it("cancels without publishing partial results", async () => {
	const controller = new AbortController();
	const run = vi.fn(async () => {
		controller.abort();
		return [];
	});
	await expect(
		scanRecording(input, 12250, [clip], controller.signal, vi.fn(), run),
	).rejects.toMatchObject({ name: "AbortError" });
	expect(run).toHaveBeenCalledOnce();
});

it("excludes Vision startup from scan time estimates", async () => {
	const progress = vi.fn();
	const clock = vi.spyOn(performance, "now");
	try {
		clock.mockReturnValueOnce(35000).mockReturnValueOnce(37000).mockReturnValueOnce(39000);
		await scanRecording(
			input,
			15000,
			[clip],
			new AbortController().signal,
			progress,
			async () => [],
		);
		expect(progress.mock.calls.map(([value]) => value.remainingSeconds)).toEqual([
			undefined,
			2,
			undefined,
		]);
		expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ percent: 100 }));
	} finally {
		clock.mockRestore();
	}
});

it("freezes a tracked redaction during a hold and delays subsequent detections", () => {
	const frames = Array.from({ length: 30 }, (_, i) => ({
		timeMs: i * 100,
		boxes: i < 10 || i >= 20 ? [{ ...box, y: 0.1 + i * 0.01 }] : [],
	}));
	const held = {
		...clip,
		endMs: 5000,
		freezeFrames: [{ id: "hold", offsetMs: 500, durationMs: 2000 }],
	};
	const matches = timelineMatches(frames, [held]);
	expect(matches.map((m) => [m.startMs, m.endMs])).toEqual([
		[0, 3000],
		[3900, 5000],
	]);
	const block = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	const original = createAnnotation({
		...groupMaskMatches(timelineMatches(frames, [{ ...clip, endMs: 3000 }])),
		id: "ref",
		type: "blur",
	});
	for (const [at, source] of [
		[1500, 500],
		[2700, 700],
		[4200, 2200],
	]) {
		expect(activeMasks([block], at)[0].position.y).toBeCloseTo(
			activeMasks([original], source)[0].position.y,
		);
	}
	expect(activeMasks([block], 3500)).toHaveLength(0);
});

it("samples an off-grid held frame without losing regular samples", async () => {
	const sampled: number[] = [];
	const matches = await scanRecording(
		input,
		500,
		[{ ...clip, endMs: 2500, freezeFrames: [{ id: "h", offsetMs: 155, durationMs: 2000 }] }],
		new AbortController().signal,
		vi.fn(),
		async ({ startMs, endMs }) =>
			Array.from({ length: Math.ceil((endMs - startMs) / 100) }, (_, i) => {
				const timeMs = startMs + i * 100;
				sampled.push(timeMs);
				return { timeMs, boxes: timeMs === 155 ? [box] : [] };
			}),
	);
	expect(sampled).toEqual([0, 100, 155, 200, 300, 400]);
	expect(matches[0].startMs).toBeLessThanOrEqual(155);
	expect(matches[0].endMs).toBeGreaterThanOrEqual(2155);
});

it("covers a final held frame at the exclusive end of moving footage", () => {
	const matches = timelineMatches(
		[
			{ timeMs: 100, boxes: [] },
			{ timeMs: 155, boxes: [box] },
			{ timeMs: 200, boxes: [] },
		],
		[{ ...clip, endMs: 2155, freezeFrames: [{ id: "held", offsetMs: 155, durationMs: 2000 }] }],
	);
	expect(matches[0]).toMatchObject({ previewMs: 155, endMs: 2155 });
	const mask = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	for (const at of [155, 1500, 2155]) expect(activeMasks([mask], at)).toHaveLength(1);
});

it("pins masks to the exact held source after rounding, reopening and retiming", () => {
	const frames = [0.1, 0.1, 0.6].map((y, i) => ({
		timeMs: 100 * i,
		boxes: [{ ...box, y }],
	}));
	const original = {
		...clip,
		endMs: 2800,
		freezeFrames: [{ id: "held", offsetMs: 100, durationMs: 2000 }],
	};
	const fast = changeClipSpeed(original, 8);
	const scan = (input: typeof fast) =>
		createAnnotation({
			...groupMaskMatches(timelineMatches(frames, [input])),
			id: "mask",
			type: "blur",
		});
	const expected = activeMasks([scan(original)], 100)[0].position.y;
	const [retimed] = rippleRegions([scan(original)], [original], [fast]);
	for (const mask of [scan(fast), retimed]) {
		const reopened = createAnnotation(JSON.parse(JSON.stringify(mask)));
		// The video holds source 100 ms at rounded output 13 ms, not source 104 ms.
		for (const at of [13, 1000, 2012.9]) {
			expect(activeMasks([reopened], at)[0].position.y).toBeCloseTo(expected);
		}
		const [restored] = rippleRegions([reopened], [fast], [original]);
		expect(activeMasks([restored], 1500)[0].position.y).toBeCloseTo(expected);
	}
});

it("anchors a late-starting redaction when the clip is sped up after scanning", () => {
	const frames = [0, 100, 200, 300, 400].map((timeMs) => ({
		timeMs,
		boxes: timeMs < 300 ? [] : [{ ...box, y: timeMs === 300 ? 0.1 : 0.6 }],
	}));
	const original = {
		...clip,
		endMs: 2800,
		freezeFrames: [{ id: "held", offsetMs: 300, durationMs: 2000 }],
	};
	const mask = createAnnotation({
		...groupMaskMatches(timelineMatches(frames, [original])),
		id: "mask",
		type: "blur",
	});
	const retimed = rippleRegions([mask], [original], [changeClipSpeed(original, 8)]);
	expect(activeMasks(retimed, 1000)[0].position.y).toBeCloseTo(
		activeMasks([mask], 300)[0].position.y,
	);
});

it("keeps adjacent rounded holds on their own detected frames", () => {
	const frames = [0, 1, 3, 100].map((timeMs) => ({
		timeMs,
		boxes: [{ ...box, y: timeMs < 3 ? 0.1 : 0.6 }],
	}));
	const held = {
		...clip,
		speed: 8,
		endMs: 4100,
		freezeFrames: [
			{ id: "a", offsetMs: 1, durationMs: 2000 },
			{ id: "b", offsetMs: 3, durationMs: 2000 },
		],
	};
	const mask = createAnnotation({
		...groupMaskMatches(timelineMatches(frames, [held])),
		id: "mask",
		type: "blur",
	});
	expect(activeMasks([mask], 1000)[0].position.y).toBeCloseTo(9.25);
	expect(activeMasks([mask], 3000)[0].position.y).toBeCloseTo(59.25);
});

it("discards only footage rounded away before a hold when applying a scan", async () => {
	const matches = await scanRecording(
		input,
		900,
		[
			{
				...clip,
				sourceStartMs: 100,
				endMs: 2100,
				speed: 8,
				freezeFrames: [{ id: "held", offsetMs: 3, durationMs: 2000 }],
			},
		],
		new AbortController().signal,
		vi.fn(),
		async ({ startMs, endMs }) =>
			Array.from({ length: Math.ceil((endMs - startMs) / 100) }, (_, i) => {
				const timeMs = startMs + i * 100;
				return { timeMs, boxes: timeMs === 100 || timeMs === 300 ? [box] : [] };
			}),
	);
	const mask = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	expect(matches.map((m) => m.previewMs)).toEqual([300]);
	expect(activeMasks([mask], 1000)).toHaveLength(0);
	expect(activeMasks([mask], 2025)).toHaveLength(1);
});

it("preserves a detection visible only during a held frame", () => {
	const held = {
		...clip,
		speed: 8,
		endMs: 4100,
		freezeFrames: [
			{ id: "a", offsetMs: 1, durationMs: 2000 },
			{ id: "b", offsetMs: 3, durationMs: 2000 },
		],
	};
	const matches = timelineMatches(
		[
			{ timeMs: 1, boxes: [box] },
			{ timeMs: 3, boxes: [] },
		],
		[held],
	);
	const mask = createAnnotation({ ...groupMaskMatches(matches), id: "mask", type: "blur" });
	expect(activeMasks([mask], 0)).toHaveLength(1);
	expect(activeMasks([mask], 1999.9)).toHaveLength(1);
	expect(activeMasks([mask], 3000)).toHaveLength(0);
});

it("ends a detection before an empty hold even when another area extends the group", () => {
	const held = {
		...clip,
		endMs: 2500,
		freezeFrames: [{ id: "held", offsetMs: 200, durationMs: 2000 }],
	};
	const frames = [0, 100, 200, 300, 400].map((timeMs) => ({
		timeMs,
		boxes: timeMs < 200 || timeMs === 400 ? [box] : [],
	}));
	const matches = timelineMatches(frames, [held]);
	for (const selected of [matches.slice(0, 1), matches]) {
		const mask = createAnnotation({ ...groupMaskMatches(selected), id: "mask", type: "blur" });
		const reopened = createAnnotation(JSON.parse(JSON.stringify(mask)));
		expect(activeMasks([reopened], 199.999)).toHaveLength(1);
		for (const at of [200, 1000, 2199.999]) {
			expect(activeMasks([reopened], at)).toHaveLength(0);
		}
		expect(activeMasks([reopened], 2500)).toHaveLength(selected.length - 1);
	}
});

it.each([
	{ speed: 2, first: 99, second: 100, later: 300, start: 50 },
	{ speed: 8, first: 1, second: 3, later: 200, start: 0 },
])("keeps only the detected adjacent hold covered at $speed× after reopening", ({
	speed,
	first,
	second,
	later,
	start,
}) => {
	const held = {
		...clip,
		speed,
		endMs: 4000 + 800 / speed,
		freezeFrames: [
			{ id: "a", offsetMs: first, durationMs: 2000 },
			{ id: "b", offsetMs: second, durationMs: 2000 },
		],
	};
	const frames = [0, first, second, later - 100, later].map((timeMs) => ({
		timeMs,
		boxes: timeMs === first || timeMs === later ? [box] : [],
	}));
	const matches = timelineMatches(frames, [held]);
	expect(matches).toHaveLength(2);
	for (const selected of [matches.slice(0, 1), matches]) {
		const mask = createAnnotation({
			...groupMaskMatches(selected),
			id: "mask",
			type: "blur",
		});
		const reopened = createAnnotation(JSON.parse(JSON.stringify(mask)));
		for (const at of [start, 1000, start + 1999.999]) {
			expect(activeMasks([reopened], at)).toHaveLength(1);
		}
		for (const at of [start + 2000, 3000, start + 3999.999]) {
			expect(activeMasks([reopened], at)).toHaveLength(0);
		}
		expect(activeMasks([reopened], 4000 + later / speed)).toHaveLength(selected.length - 1);
	}
});
