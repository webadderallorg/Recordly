import { describe, expect, it, vi } from "vitest";
import type { DrawingStroke } from "@/shared/drawingStrokes";
import type { ClipRegion } from "../types";
import { applyRecordedDrawings } from "./useAutoApplyDrawings";

const stroke: DrawingStroke = {
	tool: "pen",
	color: "#ff3b30",
	width: 0.004,
	points: [
		[0.1, 0.1],
		[0.4, 0.4],
	],
	startMs: 1000,
	endMs: 1500,
	removedMs: 4000,
};

function clip(overrides: Partial<ClipRegion> = {}): ClipRegion {
	return { id: "clip-1", startMs: 0, endMs: 10000, speed: 1, ...overrides };
}

function input(overrides = {}) {
	return {
		sourcePath: "/video.mp4",
		ready: true,
		isSavedProject: false,
		totalMs: 10000,
		clipRegions: [clip()],
		cursorTelemetrySourcePath: "/video.mp4",
		recordingDrawings: [stroke],
		recordingDrawingsLoadedSourcePath: "/video.mp4",
		onDrawingBoards: vi.fn(),
		...overrides,
	};
}

describe("applyRecordedDrawings", () => {
	it("adds a board for a fresh unedited take", () => {
		const onDrawingBoards = vi.fn();
		expect(applyRecordedDrawings(input({ onDrawingBoards }))).toBe(true);
		expect(onDrawingBoards).toHaveBeenCalledOnce();
		expect(onDrawingBoards.mock.calls[0][0][0]).toMatchObject({ startMs: 1000, endMs: 4000 });
	});

	it("waits until the media and the matching sidecar are loaded", () => {
		const onDrawingBoards = vi.fn();
		expect(applyRecordedDrawings(input({ ready: false, onDrawingBoards }))).toBe(false);
		expect(
			applyRecordedDrawings(
				input({ cursorTelemetrySourcePath: "/other.mp4", onDrawingBoards }),
			),
		).toBe(false);
		expect(onDrawingBoards).not.toHaveBeenCalled();
	});

	it("keeps waiting while telemetry retries are pending", () => {
		const onDrawingBoards = vi.fn();
		expect(
			applyRecordedDrawings(
				input({
					recordingDrawings: [],
					recordingDrawingsLoadedSourcePath: null,
					onDrawingBoards,
				}),
			),
		).toBe(false);
		expect(onDrawingBoards).not.toHaveBeenCalled();
	});

	it("waits for a stale clip to catch up with the new take", () => {
		const onDrawingBoards = vi.fn();
		expect(
			applyRecordedDrawings(input({ clipRegions: [clip({ endMs: 500 })], onDrawingBoards })),
		).toBe(false);
		expect(onDrawingBoards).not.toHaveBeenCalled();
		expect(applyRecordedDrawings(input({ onDrawingBoards }))).toBe(true);
		expect(onDrawingBoards).toHaveBeenCalledOnce();
	});
	it("leaves saved projects and edited timelines alone", () => {
		const onDrawingBoards = vi.fn();
		expect(applyRecordedDrawings(input({ isSavedProject: true, onDrawingBoards }))).toBe(true);
		expect(
			applyRecordedDrawings(
				input({
					clipRegions: [clip({ endMs: 6000 }), clip({ id: "b", startMs: 6000 })],
					onDrawingBoards,
				}),
			),
		).toBe(true);
		expect(
			applyRecordedDrawings(input({ clipRegions: [clip({ speed: 2 })], onDrawingBoards })),
		).toBe(true);
		expect(onDrawingBoards).not.toHaveBeenCalled();
	});

	it("does nothing when nothing was drawn", () => {
		const onDrawingBoards = vi.fn();
		expect(applyRecordedDrawings(input({ recordingDrawings: [], onDrawingBoards }))).toBe(true);
		expect(onDrawingBoards).not.toHaveBeenCalled();
	});
});
