import { describe, expect, it } from "vitest";
import { convertOverlayStrokes } from "./drawingOverlayConversion";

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

	it("measures width through the frame even when its mapping clamps outside it", () => {
		// The recording covers x 0-500 of a 2000 px display; points beyond it clamp to 1.
		const [stroke] = convertOverlayStrokes(
			[raw],
			context({
				normalizePoint: (point: { x: number; y: number }) => ({
					cx: Math.min(1, Math.max(0, (point.x - 100) / 500)),
					cy: (point.y - 50) / display.height,
				}),
			}),
		);
		expect(stroke.width).toBeCloseTo(6 / 500);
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
