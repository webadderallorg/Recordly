import { describe, expect, it } from "vitest";
import { type AnnotationRegion, DEFAULT_ANNOTATION_STYLE } from "@/components/video-editor/types";
import { renderAnnotations } from "./annotationRenderer";

function drawingRegion(): AnnotationRegion {
	return {
		id: "drawing-1",
		startMs: 2000,
		endMs: 8000,
		type: "drawing",
		content: "",
		position: { x: 0, y: 0 },
		size: { width: 100, height: 100 },
		style: { ...DEFAULT_ANNOTATION_STYLE },
		zIndex: 1,
		drawingStrokes: [
			{
				tool: "line",
				color: "#ff3b30",
				width: 0.01,
				points: [
					[0, 0],
					[1, 1],
				],
				startMs: 500,
				endMs: 1000,
				removedMs: 4000,
			},
		],
	};
}

function createContext() {
	const calls: string[] = [];
	const lineEnds: Array<[number, number]> = [];
	const record = (name: string) => () => {
		calls.push(name);
	};
	const ctx = new Proxy(
		{
			lineTo: (x: number, y: number) => lineEnds.push([x, y]),
			measureText: () => ({ width: 20 }),
			translate: (x: number, y: number) => calls.push(`translate:${x},${y}`),
		},
		{
			get: (target, key: string) =>
				key in target ? target[key as keyof typeof target] : record(key),
			set: () => true,
		},
	);
	return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, lineEnds };
}

describe("renderAnnotations drawing annotations", () => {
	it("exports only the samples reached at the adjusted time in cropped coordinates", async () => {
		const drawing = drawingRegion();
		const region = {
			...drawing,
			drawingPlaybackRate: 2,
			drawingOffsetMs: 100,
			drawingStrokes: [
				{
					...drawing.drawingStrokes![0],
					points: [
						[0.5, 0.25],
						[0.75, 0.5],
						[1, 1],
					] as Array<[number, number]>,
					pointTimesMs: [500, 700, 900],
				},
			],
		};
		const { ctx, lineEnds } = createContext();
		await renderAnnotations(ctx, [region], 1920, 1080, 2300, 1, undefined, undefined, {
			x: 0,
			y: 0,
			width: 1600,
			height: 900,
			sourceCrop: { x: 0.5, y: 0.25, width: 0.5, height: 0.5 },
		});
		expect(lineEnds).toEqual([[800, 450]]);
	});
	it("draws strokes relative to the annotation start while it is active", async () => {
		const active = createContext();
		await renderAnnotations(active.ctx, [drawingRegion()], 1920, 1080, 3000);
		expect(active.calls).toContain("translate:0,0");
		expect(active.calls).toContain("stroke");
	});

	it("draws nothing outside the annotation or after the stroke is removed", async () => {
		const outside = createContext();
		await renderAnnotations(outside.ctx, [drawingRegion()], 1920, 1080, 1000);
		expect(outside.calls).not.toContain("stroke");

		const removed = createContext();
		await renderAnnotations(removed.ctx, [drawingRegion()], 1920, 1080, 7000);
		expect(removed.calls).not.toContain("stroke");
	});
});

it("renders the correct stroke time after a clip speed change", async () => {
	const region = { ...drawingRegion(), drawingPlaybackRate: 2, drawingOffsetMs: 100 };
	const { ctx, calls, lineEnds } = createContext();
	await renderAnnotations(ctx, [region], 1920, 1080, 2300);
	// 300 ms at 2x plus the 100 ms offset reveals 40% of the 500–1000 ms stroke.
	expect(lineEnds).toEqual([[768, 432]]);
	expect(calls).toContain("stroke");
});
it("respects z-order when strokes and text overlap", async () => {
	const drawing = drawingRegion();
	const text: AnnotationRegion = {
		...drawing,
		id: "label",
		content: "Text",
		style: { ...drawing.style, backgroundColor: "transparent" },
		type: "text",
		zIndex: 2,
	};
	const front = createContext();
	await renderAnnotations(front.ctx, [text, drawing], 1920, 1080, 3000);
	expect(front.calls.filter((name) => name === "stroke" || name === "fillText")).toEqual([
		"stroke",
		"fillText",
	]);
	const back = createContext();
	await renderAnnotations(back.ctx, [drawing, { ...text, zIndex: 0 }], 1920, 1080, 3000);
	expect(back.calls.filter((name) => name === "stroke" || name === "fillText")).toEqual([
		"fillText",
		"stroke",
	]);
});
