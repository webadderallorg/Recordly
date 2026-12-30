import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DrawingStroke } from "../../../src/shared/drawingStrokes";
import {
	closeDrawingOverlay,
	retryPendingDrawings,
	setRecordingDrawingShortcutActive,
	toggleDrawingOverlay,
} from "./drawingOverlay";

const recording = vi.hoisted(() => ({
	bounds: null as number | null,
	start: 1000,
	save: vi.fn<(strokes: DrawingStroke[]) => void>(),
}));
let contents: EventEmitter;
vi.mock("../state", () => ({ selectedSource: { id: "window:42:0" } }));
vi.mock("../cursor/telemetry", () => ({
	getCursorCaptureElapsedMs: (at: number) => at - recording.start,
	snapshotCursorCaptureClock: () => {
		const start = recording.start;
		return (at: number) => at - start;
	},
	isCursorCapturePaused: () => false,
	projectScreenPoint: ({ x, y }: { x: number; y: number }) =>
		recording.bounds === null ? null : { cx: (x - recording.bounds) / 500, cy: y / 500 },
	setRecordingDrawings: recording.save,
}));
vi.mock("electron", () => ({
	BrowserWindow: class extends EventEmitter {
		webContents = new EventEmitter();
		constructor() {
			super();
			contents = this.webContents;
		}
		setContentProtection() {}
		setAlwaysOnTop() {}
		setVisibleOnAllWorkspaces() {}
		async loadURL() {}
		isDestroyed() {
			return false;
		}
		show() {}
		focus() {}
		destroy() {
			this.emit("closed");
		}
	},
	screen: {
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 2000, height: 1000 } }),
	},
	globalShortcut: { register: () => true, unregister: vi.fn() },
}));

function draw(points: number[][], startAt = 1100) {
	const pointTimes = points.map((_, index) => startAt + 100 * index);
	const raw = [
		{
			tool: "pen",
			color: "#ff0000",
			width: 6,
			points,
			pointTimes,
			startAt,
			endAt: pointTimes[points.length - 1],
			removedAt: null,
		},
	];
	contents.emit("console-message", { message: "recordly-draw:" + JSON.stringify(raw) });
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1500);
	recording.start = 1000;
	recording.bounds = null;
	recording.save.mockClear();
	setRecordingDrawingShortcutActive(true);
	toggleDrawingOverlay();
});
afterEach(() => {
	setRecordingDrawingShortcutActive(false);
	vi.useRealTimers();
});

it("recovers a closed board alongside a new active board on its own clock", () => {
	draw([[150, 100]]);
	closeDrawingOverlay();
	expect(recording.save).toHaveBeenLastCalledWith([]);
	recording.start += 500;
	vi.setSystemTime(2500);
	toggleDrawingOverlay();
	draw([[200, 100]], 2200);
	recording.bounds = 100;
	retryPendingDrawings();
	expect(recording.save).toHaveBeenLastCalledWith([
		expect.objectContaining({
			points: [[0.1, 0.2]],
			startMs: 100,
			pointTimesMs: [100],
			removedMs: 500,
		}),
		expect.objectContaining({ points: [[0.2, 0.2]], startMs: 700, removedMs: 1000 }),
	]);
});
it("restores only the missing suffix without duplicating or moving earlier points", () => {
	recording.bounds = 100;
	draw([[150, 100]]);
	recording.bounds = null;
	draw([
		[150, 100],
		[400, 200],
	]);
	closeDrawingOverlay();
	recording.bounds = 300;
	retryPendingDrawings();
	retryPendingDrawings();
	expect(recording.save).toHaveBeenLastCalledWith([
		expect.objectContaining({
			points: [
				[0.1, 0.2],
				[0.2, 0.4],
			],
			pointTimesMs: [100, 200],
			removedMs: 500,
		}),
	]);
});
it("discards incomplete boards when the take ends", () => {
	draw([[150, 100]]);
	setRecordingDrawingShortcutActive(false);
	setRecordingDrawingShortcutActive(true);
	recording.save.mockClear();
	recording.bounds = 100;
	retryPendingDrawings();
	expect(recording.save).not.toHaveBeenCalled();
});
