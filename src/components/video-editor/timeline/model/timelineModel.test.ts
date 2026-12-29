import { describe, expect, it } from "vitest";
import {
	buildAllRegionSpans,
	buildTimelineItems,
	getAnnotationLabel,
	getAudioLabel,
	resolveDropRowId,
} from "./timelineModel";

const BASE_ANNOTATION = {
	id: "a1",
	startMs: 200,
	endMs: 1200,
	position: { x: 0, y: 0 },
	size: { width: 1, height: 1 },
	style: {
		fontSize: 12,
		color: "#fff",
		backgroundColor: "transparent",
		borderRadius: 0,
		fontFamily: "Inter",
		fontWeight: "normal" as const,
		fontStyle: "normal" as const,
		textDecoration: "none" as const,
		textAlign: "left" as const,
	},
	zIndex: 0,
};

describe("timeline model", () => {
	it("maps regions to timeline items and labels", () => {
		const items = buildTimelineItems({
			zoomRegions: [
				{ id: "z1", startMs: 0, endMs: 1000, depth: 2, focus: { cx: 0.5, cy: 0.5 } },
			],
			clipRegions: [{ id: "c1", startMs: 0, endMs: 4000, speed: 1 }],
			annotationRegions: [
				{
					...BASE_ANNOTATION,
					type: "text" as const,
					content: "Hello timeline",
					trackIndex: 1,
				},
			],
			audioRegions: [
				{
					id: "au1",
					startMs: 500,
					endMs: 2000,
					audioPath: "/tmp/foo.mp3",
					volume: 1,
					trackIndex: 0,
				},
			],
		});

		expect(items).toHaveLength(4);
		expect(items.find((i) => i.id === "a1")?.rowId).toBe("row-annotation-1");
		expect(items.find((i) => i.id === "au1")?.label).toBe("foo");
	});

	it("exposes clip freeze frame holds relative to the clip start", () => {
		const items = buildTimelineItems({
			zoomRegions: [],
			clipRegions: [
				{
					id: "c1",
					startMs: 1_000,
					endMs: 13_000,
					speed: 1,
					freezeFrames: [{ id: "freeze-1", offsetMs: 4_000, durationMs: 2_000 }],
				},
			],
			annotationRegions: [],
			audioRegions: [],
		});

		expect(items[0]).toMatchObject({
			span: { start: 1_000, end: 13_000 },
			sourceSpan: { start: 1_000, end: 11_000 },
			freezeSpans: [{ sourceMs: 5_000, start: 4_000, end: 6_000 }],
		});
	});

	it("exposes clip speed for non-default speed labels", () => {
		const items = buildTimelineItems({
			zoomRegions: [],
			clipRegions: [{ id: "c1", startMs: 0, endMs: 8000, speed: 0.5 }],
			annotationRegions: [],
			audioRegions: [],
		});

		expect(items[0]).toMatchObject({
			id: "c1",
			label: "Clip 1 0.5x",
			speedValue: 0.5,
		});
	});

	it("maps trimmed audio to its source waveform and earliest left edge", () => {
		const input = {
			zoomRegions: [],
			clipRegions: [],
			annotationRegions: [],
			audioRegions: [
				{
					id: "audio-1",
					startMs: 3000,
					endMs: 6000,
					sourceStartMs: 2000,
					audioPath: "/song.wav",
					volume: 1,
				},
			],
		};

		expect(buildTimelineItems(input)[0]).toMatchObject({
			span: { start: 3000, end: 6000 },
			sourceSpan: { start: 2000, end: 5000 },
		});
		expect(buildAllRegionSpans(input)[0]).toMatchObject({ minResizeStartMs: 1000 });
	});

	it("keeps a split clip's sourceSpan in source coordinates", () => {
		const items = buildTimelineItems({
			zoomRegions: [],
			// The right half of a 2x clip split at timeline 10s: it still sits at
			// 10s but reads from 20s.
			clipRegions: [
				{ id: "c1", startMs: 10_000, endMs: 60_000, sourceStartMs: 20_000, speed: 2 },
			],
			annotationRegions: [],
			audioRegions: [],
		});

		expect(items[0]).toMatchObject({
			span: { start: 10_000, end: 60_000 },
			sourceSpan: { start: 20_000, end: 120_000 },
		});
	});

	it("builds all variant labels for annotation and audio", () => {
		expect(getAnnotationLabel({ ...BASE_ANNOTATION, type: "blur", content: "" })).toBe("Mask");
		expect(getAnnotationLabel({ ...BASE_ANNOTATION, type: "text", content: "   " })).toBe(
			"Empty text",
		);
		expect(
			getAnnotationLabel({
				...BASE_ANNOTATION,
				type: "text",
				content: "abcdefghijklmnopqrstuvwxyz",
			}),
		).toBe("abcdefghijklmnopqrstuvwxyz");
		expect(getAnnotationLabel({ ...BASE_ANNOTATION, type: "image", content: "x" })).toBe(
			"Image",
		);
		expect(getAnnotationLabel({ ...BASE_ANNOTATION, type: "figure", content: "x" })).toBe(
			"Arrow",
		);

		expect(
			getAudioLabel({
				id: "1",
				startMs: 0,
				endMs: 1,
				audioPath: "C:\\x\\y\\z.wav",
				volume: 1,
			}),
		).toBe("z");
		expect(getAudioLabel({ id: "2", startMs: 0, endMs: 1, audioPath: "", volume: 1 })).toBe(
			"Audio",
		);
	});

	it("builds row spans for dnd constraints", () => {
		const spans = buildAllRegionSpans({
			zoomRegions: [
				{ id: "z1", startMs: 0, endMs: 1000, depth: 2, focus: { cx: 0.5, cy: 0.5 } },
			],
			clipRegions: [{ id: "c1", startMs: 0, endMs: 4000, speed: 1 }],
			audioRegions: [
				{
					id: "au1",
					startMs: 500,
					endMs: 2000,
					audioPath: "x.wav",
					volume: 1,
					trackIndex: 2,
				},
			],
		});
		expect(spans.map((s) => s.rowId)).toEqual(["row-zoom", "row-clip", "row-audio-2"]);
	});

	it("keeps items in their domain rows during dnd", () => {
		const items = [
			{
				id: "a1",
				rowId: "row-annotation-1",
				span: { start: 0, end: 1 },
				label: "A",
				variant: "annotation" as const,
			},
			{
				id: "au1",
				rowId: "row-audio-2",
				span: { start: 0, end: 1 },
				label: "X",
				variant: "audio" as const,
			},
			{
				id: "z1",
				rowId: "row-zoom",
				span: { start: 0, end: 1 },
				label: "Z",
				variant: "zoom" as const,
			},
		];
		expect(resolveDropRowId("a1", "row-audio-0", items)).toBe("row-annotation-1");
		expect(resolveDropRowId("a1", "row-annotation-3", items)).toBe("row-annotation-3");
		expect(resolveDropRowId("au1", "row-annotation-1", items)).toBe("row-audio-2");
		expect(resolveDropRowId("au1", "row-audio-7", items)).toBe("row-audio-7");
		expect(resolveDropRowId("z1", "row-audio-1", items)).toBe("row-zoom");
		expect(resolveDropRowId("unknown", "row-audio-1", items)).toBe("row-audio-1");
	});
});

it("keeps hold data stable across unrelated timeline edits and refreshes it on a hold edit", () => {
	const clip = {
		id: "held",
		startMs: 0,
		endMs: 2000,
		speed: 1,
		freezeFrames: [{ id: "hold", offsetMs: 500, durationMs: 250 }],
	};
	const rows = { clipRegions: [clip], zoomRegions: [], annotationRegions: [], audioRegions: [] };
	const first = buildTimelineItems(rows)[0].freezeSpans;
	const edited = buildTimelineItems({
		...rows,
		zoomRegions: [
			{ id: "zoom", startMs: 0, endMs: 200, depth: 2, focus: { cx: 0.5, cy: 0.5 } },
		],
	});
	expect(edited.find((item) => item.id === clip.id)?.freezeSpans).toBe(first);
	const moved = buildTimelineItems({
		...rows,
		clipRegions: [{ ...clip, freezeFrames: [{ ...clip.freezeFrames[0], offsetMs: 750 }] }],
	});
	expect(moved[0].freezeSpans).toEqual([{ start: 750, end: 1000, sourceMs: 750 }]);
});
