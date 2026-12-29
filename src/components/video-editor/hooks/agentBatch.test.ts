import { expect, it, vi } from "vitest";
import {
	createEditorHistoryStack,
	type EditorHistorySnapshot,
	recordEditorHistorySnapshot,
	undoEditorHistoryStack,
} from "../editorHistory";
import { DEFAULT_ANNOTATION_STYLE } from "../types";
import { agentBatch } from "./agentBatch";
import { planRetake } from "./agentBatchRetake";
import type { TimelineInput } from "./agentTimeline";

function fixture() {
	const original: EditorHistorySnapshot = {
		clipRegions: [
			{ id: "a", startMs: 0, endMs: 1000, speed: 2, sourceStartMs: 6000 },
			{ id: "b", startMs: 1000, endMs: 1500, speed: 1 },
		],
		zoomRegions: [
			{ id: "z", startMs: 100, endMs: 1200, depth: 2, focus: { cx: 0.5, cy: 0.5 } },
		],
		audioRegions: [
			{ id: "sound", audioPath: "test.wav", volume: 1, startMs: 1100, endMs: 1400 },
		],
		speedRegions: [],
		annotationRegions: [],
		autoCaptions: [],
		sourceAudioTrackSettingsByClip: { a: { mic: { volume: 0.5, normalize: false } } },
		defaultSourceAudioTrackSettings: {},
		selectedZoomId: null,
		selectedClipId: null,
		selectedAnnotationId: null,
		selectedAudioId: null,
	};
	const next = { ...original };
	const setters = {
		setClipRegions: vi.fn((v) => {
			next.clipRegions = v;
		}),
		setZoomRegions: vi.fn((v) => {
			next.zoomRegions = v;
		}),
		setAudioRegions: vi.fn((v) => {
			next.audioRegions = v;
		}),
		setAnnotationRegions: vi.fn((v) => {
			next.annotationRegions = v;
		}),
		setSourceAudioTrackSettingsByClip: vi.fn((v) => {
			next.sourceAudioTrackSettingsByClip = v;
		}),
	};
	const input = {
		t: { ...original, ...setters },
		nextLayer: { current: 1 },
		stillCurrent: () => true,
		addVideo: vi.fn().mockResolvedValue("fresh"),
	} as unknown as TimelineInput;
	return { original, next, input, setters };
}
it("aborts the entire batch on a late interval conflict including layers and overrides", async () => {
	const { original, next, input, setters } = fixture();
	const before = structuredClone(original);
	const result = await agentBatch(input, {
		action: "batch",
		op: "apply",
		dryRun: false,
		steps: [
			{ op: "split", atMs: 400 },
			{
				op: "redact",
				startMs: 200,
				endMs: 300,
				x: 10,
				y: 10,
				width: 20,
				height: 20,
				color: "#000000",
			},
			{ op: "add_zoom", startMs: 200, endMs: 350, depth: 2, focus: { cx: 0.5, cy: 0.5 } },
		],
	});
	expect(result).toMatchObject({ error: expect.stringContaining("Step 3") });
	expect(next).toEqual(before);
	expect(input.nextLayer.current).toBe(1);
	for (const setter of Object.values(setters)) expect(setter).not.toHaveBeenCalled();
});

it("applies edits in order and commits one complete undoable snapshot", async () => {
	const { original, next, input, setters } = fixture();
	const history = createEditorHistoryStack();
	recordEditorHistorySnapshot(history, original);
	const steps = [
		{ op: "mute", id: "b", muted: true },
		{ op: "delete_clip", id: "a" },
		{ op: "edit_zoom", id: "z", endMs: 300 },
	] as const;
	expect(
		await agentBatch(input, { action: "batch", op: "apply", dryRun: true, steps: [...steps] }),
	).toMatchObject({ durationMs: 500, applied: false });
	expect(next).toEqual(original);
	expect(
		await agentBatch(input, { action: "batch", op: "apply", dryRun: false, steps: [...steps] }),
	).toMatchObject({ applied: true });
	expect(next.clipRegions).toMatchObject([
		{ id: "b", muted: true, startMs: 0, endMs: 500, sourceStartMs: 1000 },
	]);
	expect(next.zoomRegions).toMatchObject([{ id: "z", startMs: 0, endMs: 300 }]);
	expect(next.audioRegions).toMatchObject([{ startMs: 100, endMs: 400 }]);
	for (const setter of Object.values(setters)) expect(setter).toHaveBeenCalledTimes(1);
	recordEditorHistorySnapshot(history, next);
	expect(undoEditorHistoryStack(history, next)).toEqual(original);
});
it("replaces only the chosen section, keeping sped-up source offsets, masks and mixes", () => {
	const { original } = fixture();
	original.annotationRegions.push({
		id: "mask",
		startMs: 200,
		endMs: 800,
		type: "blur",
		content: "",
		blurColor: "#000000",
		position: { x: 0, y: 0 },
		size: { width: 30, height: 15 },
		style: DEFAULT_ANNOTATION_STYLE,
		zIndex: 1,
	});
	const plan = planRetake(
		original,
		{ startMs: 300, endMs: 700 },
		{ id: "fresh", startMs: 1500, endMs: 2100, speed: 1, sourceStartMs: 9000 },
	);
	expect(plan.clipRegions).toMatchObject([
		{ id: "a", startMs: 0, endMs: 300, sourceStartMs: 6000 },
		{ id: "fresh", startMs: 300, endMs: 900, sourceStartMs: 9000 },
		{ startMs: 900, endMs: 1200, sourceStartMs: 7400 },
		{ id: "b", startMs: 1200, endMs: 1700, sourceStartMs: 1000 },
	]);
	expect(plan.zoomRegions).toMatchObject([
		{ startMs: 100, endMs: 300 },
		{ startMs: 900, endMs: 1400 },
	]);
	expect(plan.annotationRegions).toMatchObject([
		{ id: "mask", startMs: 200, endMs: 300, blurColor: "#000000" },
		{ startMs: 900, endMs: 1000, blurColor: "#000000" },
	]);
	expect(plan.annotationRegions[1].id).not.toBe("mask");
	expect(plan.sourceAudioTrackSettingsByClip[plan.clipRegions[2].id]).toEqual(
		original.sourceAudioTrackSettingsByClip.a,
	);
	expect(plan.audioRegions).toMatchObject([{ startMs: 1300, endMs: 1600 }]);
});
it("copies existing footage with source effects across a multi-clip replacement", async () => {
	const { next, input } = fixture();
	await agentBatch(input, {
		action: "batch",
		op: "retake",
		startMs: 400,
		endMs: 1400,
		clipId: "b",
	});
	expect(next.clipRegions).toMatchObject([
		{ id: "a", endMs: 400 },
		{ startMs: 400, sourceStartMs: 1000, endMs: 900 },
		{ id: "b", sourceStartMs: 1400, endMs: 1000 },
	]);
	expect(next.zoomRegions).toMatchObject([
		{ startMs: 100, endMs: 400 },
		{ startMs: 400, endMs: 600 },
	]);
	expect(input.addVideo).not.toHaveBeenCalled();
});
it("validates bounds before opening an import and retains a revision guard", async () => {
	const { input } = fixture();
	const edit = {
		action: "batch",
		op: "retake",
		startMs: 0,
		endMs: 1500,
		mediaPath: "retake.mp4",
	} as const;
	expect(await agentBatch(input, { ...edit, endMs: 1501 })).toHaveProperty("error");
	expect(input.addVideo).not.toHaveBeenCalled();
	expect(await agentBatch(input, edit)).toMatchObject({ id: "fresh" });
	expect(input.addVideo).toHaveBeenCalledWith("retake.mp4", undefined, input.stillCurrent, {
		startMs: 0,
		endMs: 1500,
	});
});
it("rejects a retake tail that starts at EOF but keeps a representable source millisecond", () => {
	const { original } = fixture();
	const clip = {
		id: "slow",
		speed: 0.5,
		startMs: 0,
		endMs: 2000,
		sourceStartMs: 0,
		sourceMaxMs: 1000,
	};
	original.clipRegions = [clip];
	const plan = (endMs: number) =>
		planRetake(
			original,
			{ startMs: 0, endMs },
			{ id: "replace", speed: 1, startMs: 0, endMs: 500 },
		);
	expect(() => plan(1999)).toThrow("invalid source interval");
	expect(original.clipRegions).toEqual([clip]);
	expect(plan(1998).clipRegions[1]).toMatchObject({ sourceStartMs: 999, endMs: 502 });
});
it("rejects a retake when its retained tail would lose a source millisecond", () => {
	const { original } = fixture();
	original.clipRegions = [
		{ id: "a", startMs: 0, endMs: 802, speed: 1.25, sourceStartMs: 0, sourceEndMs: 1003 },
	];
	expect(() =>
		planRetake(
			original,
			{ startMs: 0, endMs: 1 },
			{ id: "new", speed: 1, startMs: 0, endMs: 40 },
		),
	).toThrow("invalid source interval");
});
it.each(["trim", "split"] as const)("rejects an empty source after a slow %s", async (op) => {
	const { input, setters } = fixture();
	input.t.clipRegions = [{ id: "slow", speed: 0.25, startMs: 0, endMs: 1000 }];
	const run = (time: number) =>
		agentBatch(input, {
			action: "batch",
			op: "apply",
			dryRun: false,
			steps: [
				op === "split" ? { op, atMs: time } : { op, id: "slow", startMs: 0, endMs: time },
			],
		});
	expect(await run(1)).toHaveProperty("error");
	expect(setters.setClipRegions).not.toHaveBeenCalled();
	expect(await run(4)).toMatchObject({ applied: true });
});
