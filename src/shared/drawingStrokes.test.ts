import { describe, expect, it } from "vitest";
import {
	type DrawingStroke,
	groupStrokesIntoBoards,
	MAX_POINTS_PER_STROKE,
	normalizeDrawingStrokes,
} from "./drawingStrokes";

function stroke(overrides: Partial<DrawingStroke> = {}): DrawingStroke {
	return {
		tool: "pen",
		color: "#ff3b30",
		width: 0.004,
		points: [
			[0.1, 0.1],
			[0.2, 0.2],
		],
		startMs: 1000,
		endMs: 1400,
		removedMs: 5000,
		...overrides,
	};
}

describe("normalizeDrawingStrokes", () => {
	it("keeps valid strokes sorted by start time", () => {
		const result = normalizeDrawingStrokes([stroke({ startMs: 3000, endMs: 3200 }), stroke()]);
		expect(result.map((entry) => entry.startMs)).toEqual([1000, 3000]);
	});

	it("bounds unsafe values while preserving off-frame shape endpoints", () => {
		const result = normalizeDrawingStrokes([
			null,
			"stroke",
			{ tool: "laser", points: [[0, 0]] },
			{ tool: "pen", points: [] },
			{ tool: "pen", points: [["a", 1]] },
			{
				tool: "arrow",
				color: "red",
				width: 9,
				points: [
					[-1, 2],
					[0.5, 0.5],
				],
				startMs: -50,
				endMs: -100,
				removedMs: -1,
			},
		]);
		expect(result).toEqual([
			{
				tool: "arrow",
				color: "#ff3b30",
				width: 5,
				points: [
					[-1, 2],
					[0.5, 0.5],
				],
				startMs: 0,
				endMs: 0,
				removedMs: 0,
			},
		]);
	});

	it("resamples long strokes and keeps their endpoints", () => {
		const total = MAX_POINTS_PER_STROKE * 2 + 1;
		const points = Array.from({ length: total }, (_, index) => [index / (total - 1), 0.5]);
		const [result] = normalizeDrawingStrokes([stroke({ points: points as never })]);
		expect(result.points).toHaveLength(MAX_POINTS_PER_STROKE);
		expect(result.points[0]).toEqual([0, 0.5]);
		expect(result.points.at(-1)).toEqual([1, 0.5]);
		expect(result.points[MAX_POINTS_PER_STROKE / 2]?.[0]).toBeCloseTo(0.5, 2);
	});

	it("resamples times alongside points and offsets both to board time", () => {
		const total = MAX_POINTS_PER_STROKE + 100;
		const points = Array.from({ length: total }, (_, i) => [i / total, 0.5]);
		const pointTimesMs = points.map((_, i) => 1000 + i);
		const strokes = normalizeDrawingStrokes([
			{ ...stroke(), points, pointTimesMs, endMs: 1000 + total, removedMs: 6000 },
		]);
		const [board] = groupStrokesIntoBoards(strokes, 7000);
		const [timed] = board.strokes;
		expect(timed.pointTimesMs).toEqual(timed.points.map(([x]) => Math.round(x * total)));
	});

	it("bounds timestamps monotonically and drops incomplete timing data", () => {
		const [bounded, legacy] = normalizeDrawingStrokes([
			stroke({ pointTimesMs: [1700, 800] }),
			stroke({ pointTimesMs: [1000] }),
		]);
		expect(bounded.pointTimesMs).toEqual([1400, 1400]);
		expect(legacy.pointTimesMs).toBeUndefined();
	});

	it("ignores non arrays", () => {
		expect(normalizeDrawingStrokes({ strokes: [] })).toEqual([]);
	});
});

describe("groupStrokesIntoBoards", () => {
	it("starts a new board once everything drawn before was removed", () => {
		const boards = groupStrokesIntoBoards(
			[
				stroke({ startMs: 1000, endMs: 1400, removedMs: 4000 }),
				stroke({ startMs: 2000, endMs: 2500, removedMs: 4000 }),
				stroke({ startMs: 9000, endMs: 9300, removedMs: 12000 }),
			],
			60000,
		);
		expect(boards).toHaveLength(2);
		expect(boards[0]).toMatchObject({ startMs: 1000, endMs: 4000 });
		expect(boards[0].strokes.map((entry) => entry.startMs)).toEqual([0, 1000]);
		expect(boards[0].strokes[0].removedMs).toBe(3000);
		expect(boards[1]).toMatchObject({ startMs: 9000, endMs: 12000 });
	});

	it("keeps a stroke in the same board while an earlier one is still visible", () => {
		const boards = groupStrokesIntoBoards(
			[
				stroke({ startMs: 1000, endMs: 1200, removedMs: 8000 }),
				stroke({ startMs: 3000, endMs: 3200, removedMs: 4000 }),
				stroke({ startMs: 5000, endMs: 5200, removedMs: 8000 }),
			],
			60000,
		);
		expect(boards).toHaveLength(1);
		expect(boards[0].strokes).toHaveLength(3);
	});

	it("drops strokes after the recording and caps a board at the video length", () => {
		const boards = groupStrokesIntoBoards(
			[
				stroke({ startMs: 1000, endMs: 1200, removedMs: 99000 }),
				stroke({ startMs: 70000, endMs: 70200, removedMs: 71000 }),
			],
			10000,
		);
		expect(boards).toHaveLength(1);
		expect(boards[0].endMs).toBe(10000);
	});
});
