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
	const record = (name: string) => () => {
		calls.push(name);
	};
	const ctx = new Proxy(
		{ translate: (x: number, y: number) => calls.push(`translate:${x},${y}`) },
		{
			get: (target, key: string) =>
				key in target ? target[key as keyof typeof target] : record(key),
			set: () => true,
		},
	);
	return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe("renderAnnotations drawing annotations", () => {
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
