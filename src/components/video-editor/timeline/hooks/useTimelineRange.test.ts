import { describe, expect, it } from "vitest";

import { resizeTimelineRange } from "../core/time";
import { resolveTimelineWheelPanDeltaPx } from "./useTimelineRange";

describe("resizeTimelineRange", () => {
	it("keeps the selected zoom and position when a clip is shortened", () => {
		expect(resizeTimelineRange({ start: 2000, end: 5000 }, 10000, 8000, 300)).toEqual({
			start: 2000,
			end: 5000,
		});
	});

	it("moves a zoomed viewport back into bounds without shrinking it", () => {
		expect(resizeTimelineRange({ start: 7000, end: 10000 }, 10000, 8000, 300)).toEqual({
			start: 5000,
			end: 8000,
		});
	});

	it("continues to fit the whole timeline when it was already fully visible", () => {
		expect(resizeTimelineRange({ start: 0, end: 10000 }, 10000, 12000, 300)).toEqual({
			start: 0,
			end: 12000,
		});
	});
});

describe("resolveTimelineWheelPanDeltaPx", () => {
	it("uses trackpad horizontal wheel movement for timeline panning", () => {
		expect(
			resolveTimelineWheelPanDeltaPx({
				deltaX: 24,
				deltaY: 0,
				deltaMode: 0,
			}),
		).toBe(24);
	});

	it("uses shifted vertical wheel movement for timeline panning", () => {
		expect(
			resolveTimelineWheelPanDeltaPx({
				deltaX: 0,
				deltaY: 3,
				deltaMode: 1,
				shiftKey: true,
			}),
		).toBe(48);
	});

	it("keeps ctrl wheel available for timeline zoom unless shift is also held", () => {
		expect(
			resolveTimelineWheelPanDeltaPx({
				deltaX: 0,
				deltaY: 3,
				deltaMode: 1,
				ctrlKey: true,
			}),
		).toBe(0);
		expect(
			resolveTimelineWheelPanDeltaPx({
				deltaX: 0,
				deltaY: 3,
				deltaMode: 1,
				ctrlKey: true,
				shiftKey: true,
			}),
		).toBe(48);
	});

	it("uses regular wheel movement when the timeline has no vertical overflow", () => {
		expect(
			resolveTimelineWheelPanDeltaPx({
				deltaX: 0,
				deltaY: 20,
				deltaMode: 0,
				canScrollVertically: false,
			}),
		).toBe(20);
	});
});
