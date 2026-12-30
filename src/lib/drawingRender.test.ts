import { describe, expect, it } from "vitest";
import type { DrawingStroke } from "@/shared/drawingStrokes";
import { drawDrawingStrokes } from "./drawingRender";

function createContext() {
	const calls: Array<[string, ...unknown[]]> = [];
	const record =
		(name: string) =>
		(...args: unknown[]) => {
			calls.push([name, ...args]);
		};
	const saved: Array<{ globalAlpha: number; lineWidth: number }> = [];
	const ctx = {
		save() {
			saved.push({ globalAlpha: this.globalAlpha, lineWidth: this.lineWidth });
		},
		restore() {
			Object.assign(this, saved.pop());
		},
		beginPath: record("beginPath"),
		moveTo: record("moveTo"),
		lineTo: record("lineTo"),
		quadraticCurveTo: record("quadraticCurveTo"),
		rect: record("rect"),
		clip: record("clip"),
		ellipse: record("ellipse"),
		stroke() {
			calls.push(["stroke", this.globalAlpha, this.lineWidth]);
		},
		lineWidth: 0,
		globalAlpha: 1,
	};
	return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, state: ctx };
}

function stroke(overrides: Partial<DrawingStroke> = {}): DrawingStroke {
	return {
		tool: "pen",
		color: "#0a84ff",
		width: 0.01,
		points: [
			[0, 0],
			[0.5, 0.5],
			[1, 1],
		],
		startMs: 1000,
		endMs: 2000,
		removedMs: 6000,
		...overrides,
	};
}

const strokeCount = (calls: Array<[string, ...unknown[]]>) =>
	calls.filter(([name]) => name === "stroke").length;

describe("drawDrawingStrokes", () => {
	it("projects full-recording points through the crop without clamping the path", () => {
		const { ctx, calls } = createContext();
		drawDrawingStrokes(
			ctx,
			[
				stroke({
					points: [
						[0, 0],
						[0.75, 0.5],
					],
				}),
			],
			800,
			400,
			3000,
			{ x: 0.5, y: 0.25, width: 0.5, height: 0.5 },
		);
		expect(calls).toContainEqual(["rect", 0, 0, 800, 400]);
		expect(calls).toContainEqual(["moveTo", -800, -200]);
		expect(calls).toContainEqual(["lineTo", 400, 200]);
		expect(calls).toContainEqual(["stroke", 1, 16]);
	});

	it("holds ink during pauses and reveals simultaneous samples together", () => {
		const timed = stroke({ pointTimesMs: [1000, 1900, 1900] });
		const held = createContext();
		drawDrawingStrokes(held.ctx, [timed], 1000, 500, 1899);
		expect(held.calls).toContainEqual(["lineTo", 0.01, 0]);
		const resumed = createContext();
		drawDrawingStrokes(resumed.ctx, [timed], 1000, 500, 1900);
		expect(resumed.calls).toContainEqual(["lineTo", 1000, 500]);
	});

	it("uses the last sampled shape endpoint during a drag", () => {
		const { ctx, calls } = createContext();
		drawDrawingStrokes(
			ctx,
			[stroke({ tool: "line", pointTimesMs: [1000, 1100, 1950] })],
			1000,
			500,
			1200,
		);
		expect(calls).toContainEqual(["lineTo", 500, 250]);
	});

	it("preserves the inherited annotation opacity", () => {
		for (const tool of ["pen", "highlighter"] as const) {
			const { ctx, calls, state } = createContext();
			state.globalAlpha = 0.25;
			drawDrawingStrokes(ctx, [stroke({ tool })], 1000, 500, 3000);
			expect(calls.find(([name]) => name === "stroke")?.[1]).toBeCloseTo(
				tool === "pen" ? 0.25 : 0.1,
			);
			expect(state.globalAlpha).toBe(0.25);
		}
	});
	it("clips to the annotation bounds", () => {
		const { ctx, calls } = createContext();
		drawDrawingStrokes(ctx, [stroke()], 800, 400, 3000);
		const names = calls.map(([name]) => name);
		expect(calls.find(([name]) => name === "rect")?.slice(1)).toEqual([0, 0, 800, 400]);
		expect(names.indexOf("clip")).toBeGreaterThan(-1);
		expect(names.indexOf("clip")).toBeLessThan(names.indexOf("stroke"));
	});

	it("draws nothing before a stroke starts or after it is removed", () => {
		const before = createContext();
		drawDrawingStrokes(before.ctx, [stroke()], 1000, 500, 999);
		expect(strokeCount(before.calls)).toBe(0);

		const after = createContext();
		drawDrawingStrokes(after.ctx, [stroke()], 1000, 500, 6000);
		expect(strokeCount(after.calls)).toBe(0);
	});

	it("reveals a pen stroke point by point while it is drawn", () => {
		const halfway = createContext();
		drawDrawingStrokes(halfway.ctx, [stroke()], 1000, 500, 1400);
		const full = createContext();
		drawDrawingStrokes(full.ctx, [stroke()], 1000, 500, 2500);

		const lastPoint = (calls: Array<[string, ...unknown[]]>) =>
			calls
				.filter(([name]) => name === "lineTo")
				.at(-1)
				?.slice(1);
		expect(lastPoint(halfway.calls)).toEqual([500, 250]);
		expect(lastPoint(full.calls)).toEqual([1000, 500]);
	});

	it("scales points to the frame and the width to the frame width", () => {
		const { ctx, calls } = createContext();
		drawDrawingStrokes(ctx, [stroke({ tool: "rectangle" })], 2000, 1000, 3000);
		expect(
			calls
				.filter(([name]) => name === "rect")
				.at(-1)
				?.slice(1),
		).toEqual([0, 0, 2000, 1000]);
		expect(strokeCount(calls)).toBe(1);
		expect(calls.find(([name]) => name === "stroke")?.[2]).toBe(20);
	});

	it("draws arrows with a head and highlighters translucent", () => {
		const arrow = createContext();
		drawDrawingStrokes(arrow.ctx, [stroke({ tool: "arrow" })], 1000, 500, 3000);
		expect(strokeCount(arrow.calls)).toBe(2);

		const highlighter = createContext();
		drawDrawingStrokes(highlighter.ctx, [stroke({ tool: "highlighter" })], 1000, 500, 3000);
		expect(highlighter.calls.find(([name]) => name === "stroke")?.[1]).toBe(0.4);
	});
});
