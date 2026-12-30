import { describe, expect, it } from "vitest";
import { convertOverlayStrokes, type ProjectedStroke } from "./drawingOverlayConversion";

const display = { width: 2000, height: 1000 };

function context(overrides = {}) {
	return {
		displayOrigin: { x: 100, y: 50 },
		displaySize: display,
		// A recording of the whole display: normalize against its bounds.
		normalizePoint: (point: { x: number; y: number }) => ({
			cx: (point.x - 100) / display.width,
			cy: (point.y - 50) / display.height,
		}),
		toElapsedMs: (atMs: number) => atMs - 10_000,
		closeAtMs: 18_000,
		...overrides,
	};
}

const raw = {
	tool: "pen",
	color: "#34c759",
	width: 6,
	points: [
		[0, 0],
		[1000, 500],
	],
	startAt: 11_000,
	endAt: 11_500,
	removedAt: 14_000,
};

describe("convertOverlayStrokes", () => {
	it("maps points, width and times into recording space", () => {
		const [stroke] = convertOverlayStrokes([raw], context());
		expect(stroke.points).toEqual([
			[0, 0],
			[0.5, 0.5],
		]);
		expect(stroke.width).toBeCloseTo(0.003);
		expect([stroke.startMs, stroke.endMs, stroke.removedMs]).toEqual([1000, 1500, 4000]);
	});

	it("removes strokes that are still visible when the board closes", () => {
		const [stroke] = convertOverlayStrokes([{ ...raw, removedAt: null }], context());
		expect(stroke.removedMs).toBe(8000);
	});

	it("measures width against a recorded window smaller than the display", () => {
		// The recording is a 1000 px wide window, so a 6 px stroke is 0.6% of its width.
		const [stroke] = convertOverlayStrokes(
			[raw],
			context({
				normalizePoint: (point: { x: number; y: number }) => ({
					cx: (point.x - 100) / 1000,
					cy: (point.y - 50) / 500,
				}),
			}),
		);
		expect(stroke.width).toBeCloseTo(0.006);
	});

	it("drops strokes outside a capture and keeps crossing segments for canvas clipping", () => {
		const capture = context({
			normalizePoint: ({ x, y }: { x: number; y: number }) => ({
				cx: (x - 600) / 500,
				cy: (y - 50) / display.height,
			}),
		});
		const outside = {
			...raw,
			points: [
				[200, 300],
				[200, 400],
			],
		};
		const crossing = {
			...raw,
			points: [
				[250, 300],
				[1250, 700],
			],
		};
		const result = convertOverlayStrokes([outside, crossing], capture);
		expect(result).toHaveLength(1);
		expect(result[0].points).toEqual([
			[-0.5, 0.3],
			[1.5, 0.7],
		]);
		expect(result[0].width).toBeCloseTo(6 / 500);
	});

	it("retries pending geometry without overwriting earlier valid points", () => {
		const history: ProjectedStroke[] = [];
		const missing = context({ normalizePoint: () => null });
		const window = context({
			normalizePoint: ({ x, y }: { x: number; y: number }) => ({
				cx: (x - 100) / 500,
				cy: (y - 50) / 500,
			}),
		});
		const first = { ...raw, points: [[50, 100]], pointTimes: [11000] };
		expect(convertOverlayStrokes([first], missing, history)).toEqual([]);
		const [projected] = convertOverlayStrokes([first], window, history);
		expect(projected.points).toEqual([[0.1, 0.2]]);
		expect(projected.width).toBeCloseTo(0.012);
		const next = {
			...first,
			points: [...first.points, [1000, 500]],
			pointTimes: [11000, 11200],
		};
		const [pending] = convertOverlayStrokes([next], missing, history);
		expect(pending.points).toEqual(projected.points);
		expect(pending.pointTimesMs).toEqual([1000]);
		const [complete] = convertOverlayStrokes([next], context(), history);
		expect(complete.points).toEqual([
			[0.1, 0.2],
			[0.5, 0.5],
		]);
		expect(complete.pointTimesMs).toEqual([1000, 1200]);
		expect(complete.width).toBeCloseTo(0.012);
	});

	it("projects only newly appended points after a window moves and resizes", () => {
		const history: ProjectedStroke[] = [];
		const capture = (origin: number, width: number) =>
			context({
				normalizePoint: ({ x, y }: { x: number; y: number }) => ({
					cx: (x - origin) / width,
					cy: (y - 50) / 500,
				}),
			});
		const first = { ...raw, points: [[50, 100]], pointTimes: [11000] };
		const [before] = convertOverlayStrokes([first], capture(100, 500), history);
		const later = {
			...first,
			points: [...first.points, [700, 200]],
			pointTimes: [11000, 11200],
		};
		const [after] = convertOverlayStrokes([later], capture(300, 1000), history);
		expect(before.points).toEqual([[0.1, 0.2]]);
		expect(after.points).toEqual([
			[0.1, 0.2],
			[0.5, 0.4],
		]);
		expect(after.pointTimesMs).toEqual([1000, 1200]);
		expect(after.width).toBeCloseTo(6 / 500);
	});

	it("keeps overlapping pen edges, arrowheads and the widest highlighter", () => {
		const capture = context({
			normalizePoint: ({ x, y }: { x: number; y: number }) => ({
				cx: (x - 500) / 500,
				cy: (y - 50) / 100,
			}),
		});
		const result = convertOverlayStrokes(
			[
				{
					...raw,
					width: 4,
					points: [
						[399, 0],
						[399, 80],
					],
				},
				{
					...raw,
					tool: "arrow",
					width: 4,
					points: [
						[410, -4],
						[470, -4],
					],
				},
				{
					...raw,
					tool: "highlighter",
					width: 160,
					points: [
						[480, 10],
						[500, 50],
					],
				},
			],
			capture,
		);
		expect(result.map((stroke) => stroke.width)).toEqual([0.008, 0.008, 0.32]);
	});

	it("skips malformed entries", () => {
		expect(convertOverlayStrokes("nope", context())).toEqual([]);
		expect(
			convertOverlayStrokes(
				[
					null,
					{ ...raw, points: [] },
					{ ...raw, startAt: Number.NaN },
					{ ...raw, tool: "x" },
				],
				context(),
			),
		).toEqual([]);
	});
});
