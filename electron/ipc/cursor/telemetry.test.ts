import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURSOR_TELEMETRY_VERSION, MAX_CURSOR_SAMPLES } from "../constants";

vi.mock(import("../constants"), async (original) => ({
	...(await original()),
	MAX_CURSOR_SAMPLES: 4,
}));

const { writeFile, rm } = vi.hoisted(() => ({
	writeFile: vi.fn(),
	rm: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
	default: {
		writeFile,
		rm,
	},
}));

vi.mock("electron", () => ({
	app: {
		getPath: vi.fn(() => "/tmp"),
	},
}));

vi.mock("../utils", () => ({
	getTypingTelemetryPathForVideo: (path: string) => path + ".typing.json",
	getTelemetryPathForVideo: vi.fn(() => "/tmp/recording.cursor.json"),
	getScreen: vi.fn(() => ({
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		dipToScreenPoint: () => ({ x: 492, y: 346 }),
		getPrimaryDisplay: () => ({ scaleFactor: 1 }),
		getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1, height: 1 } }),
		getAllDisplays: () => [],
	})),
}));

import {
	activeCursorSamples,
	activeTypingSamples,
	beginPortalPicker,
	clearPortalPicker,
	consumePortalPicker,
	portalDisplayId,
	portalMonitorActive,
	reservePortalPicker,
	setActiveCursorSamples,
	setActiveTypingSamples,
	setCursorCaptureStartTimeMs,
	setIsCursorCaptureActive,
	setLinuxCursorScreenPoint,
	setPendingCursorSamples,
	setPendingTypingSamples,
	setSelectedSource,
	setSelectedWindowBounds,
	setWindowsNativeCaptureActive,
	setWindowsWindowCaptureSize,
} from "../state";
import { getScreen } from "../utils";
import {
	captureRecordingZoomMarker,
	captureShortcut,
	clearActiveCursorTelemetry,
	getCursorCaptureElapsedMs,
	getNormalizedCursorPoint,
	isCurrentWaylandEvent,
	isWaylandPressInCapture,
	normalizeCursorTelemetrySamples,
	pauseCursorCapture,
	pauseCursorCaptureAtBoundary,
	persistCursorSnapshot,
	persistPendingCursorTelemetry,
	pushCursorSample,
	releaseWaylandButton,
	resetCursorCaptureClock,
	resumeCursorCapture,
	sampleCursorPoint,
	snapshotBrowserCursor,
	snapshotCursorTelemetryForPersistence,
	writeCursorTelemetry,
} from "./telemetry";
import { normalizeTypingTelemetrySamples, pendingTypingWrite } from "./typing";
import { createTypingActivityListener } from "./typingCapture";

describe("Windows window cursor coordinates", () => {
	const platform = process.platform;
	const source = { id: "window:123:0", name: "Window" };

	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "win32" });
		setSelectedSource(source);
		setSelectedWindowBounds(null);
		setWindowsNativeCaptureActive(true);
		setWindowsWindowCaptureSize({ sourceId: source.id, width: 764, height: 562 });
		setActiveCursorSamples([]);
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setSelectedWindowBounds(null);
		setWindowsNativeCaptureActive(false);
		setActiveCursorSamples([]);
	});

	it("uses the encoded frame after the source shrinks", () => {
		setSelectedWindowBounds({
			x: 112,
			y: 75,
			width: 502,
			height: 329,
			physicalOrigin: { x: 140, y: 94 },
		});
		expect(getNormalizedCursorPoint()).toEqual({ cx: 352 / 764, cy: 252 / 562 });
	});

	it("skips samples until the selected window's geometry arrives", () => {
		sampleCursorPoint();
		expect(activeCursorSamples).toEqual([]);
	});

	it("uses the fixed recording origin before and after the selected window moves", () => {
		setWindowsWindowCaptureSize({
			sourceId: source.id,
			width: 764,
			height: 562,
			physicalOrigin: { x: -100, y: 50 },
		});
		const recordedPoint = { cx: 592 / 764, cy: 296 / 562 };
		expect(getNormalizedCursorPoint()).toEqual(recordedPoint);
		setSelectedWindowBounds({
			x: 700,
			y: 500,
			width: 300,
			height: 200,
			physicalOrigin: { x: 700, y: 500 },
		});
		expect(getNormalizedCursorPoint()).toEqual(recordedPoint);
	});
});

it("normalizes a Linux screen cursor in the selected display's DIP coordinates", () => {
	vi.stubEnv("XDG_SESSION_TYPE", "x11");
	const platform = process.platform;
	Object.defineProperty(process, "platform", { value: "linux" });
	setSelectedSource({ id: "screen:1:0", name: "Left display", display_id: "2" });
	// uiohook reports a position in the merged X screen, while Electron uses DIP.
	setLinuxCursorScreenPoint({ x: 960, y: 540, space: "x11-root", updatedAt: Date.now() });
	const left = { id: 2, bounds: { x: -1536, y: 0, width: 1536, height: 864 } };
	const cursor = vi.fn(() => ({ x: -768, y: 432 }));
	const screen = {
		getCursorScreenPoint: cursor,
		getPrimaryDisplay: () => ({ scaleFactor: 1.25 }),
		getAllDisplays: () => [left],
	} as unknown as ReturnType<typeof getScreen>;
	vi.mocked(getScreen).mockReturnValue(screen);
	try {
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.5, cy: 0.5 });
		cursor.mockReturnValue({ x: -1152, y: 216 });
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.25, cy: 0.25 });
	} finally {
		vi.unstubAllEnvs();
		vi.mocked(getScreen).mockReset();
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setLinuxCursorScreenPoint(null);
	}
});

function setPortalDisplayId(id: string | null) {
	reservePortalPicker(1);
	beginPortalPicker(1)?.(id);
	consumePortalPicker(1, id);
}
it("binds the monitor only to the latest picker for the reserved HUD", () => {
	try {
		reservePortalPicker(1);
		expect(beginPortalPicker(2)).toBeUndefined();
		const late = beginPortalPicker(1);
		beginPortalPicker(1)?.("2");
		late?.("1");
		consumePortalPicker(1, "2");
		expect(portalMonitorActive).toBe(true);
		expect(portalDisplayId).toBe("2");
		late?.("1");
		expect(portalDisplayId).toBe("2");
		reservePortalPicker(1);
		beginPortalPicker(1)?.("3");
		consumePortalPicker(1, null);
		expect(portalMonitorActive).toBe(false);
		expect(portalDisplayId).toBeNull();
		// The frame must agree with a display the picker names.
		reservePortalPicker(1);
		beginPortalPicker(1)?.("3");
		consumePortalPicker(1, "2");
		expect(portalMonitorActive).toBe(false);
		expect(portalDisplayId).toBeNull();
	} finally {
		clearPortalPicker();
	}
});
it("disables tracking on a second successful picker request or an unknown display", () => {
	try {
		reservePortalPicker(7);
		beginPortalPicker(7)?.("1");
		beginPortalPicker(7)?.("2");
		consumePortalPicker(7, "2");
		expect(portalMonitorActive).toBe(false);
		reservePortalPicker(7);
		beginPortalPicker(7)?.(null);
		consumePortalPicker(7, "1");
		expect(portalMonitorActive).toBe(false);
	} finally {
		clearPortalPicker();
	}
});
it("uses the Wayland compositor cursor, already in DIP, for a whole display", () => {
	const platform = process.platform;
	Object.defineProperty(process, "platform", { value: "linux" });
	setSelectedSource({ id: "screen:1:0", name: "Display", display_id: "1" });
	setLinuxCursorScreenPoint({ x: 683, y: 192, space: "dip", updatedAt: Date.now() });
	const display = { id: 1, bounds: { x: 0, y: 0, width: 1366, height: 768 } };
	vi.mocked(getScreen).mockReturnValue({
		// Electron reports the origin on Wayland whenever the pointer is outside its windows.
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		getPrimaryDisplay: () => ({ scaleFactor: 1 }),
		getAllDisplays: () => [display],
	} as unknown as ReturnType<typeof getScreen>);
	try {
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0.5, cy: 0.25 });
		expect(isWaylandPressInCapture()).toBe(true);
		setLinuxCursorScreenPoint({ x: 1366, y: 192, space: "dip", updatedAt: Date.now() });
		expect(isWaylandPressInCapture()).toBe(false);
		setSelectedSource({ id: "screen:linux-portal", name: "Portal" });
		vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", "test");
		vi.stubEnv("XDG_SESSION_TYPE", "wayland");
		vi.mocked(getScreen).mockReturnValue({
			getAllDisplays: () => [
				display,
				{ id: 2, bounds: { x: 1366, y: 0, width: 800, height: 600 } },
			],
		} as unknown as ReturnType<typeof getScreen>);
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
		setPortalDisplayId("1");
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
		setPortalDisplayId("2");
		expect(isWaylandPressInCapture()).toBe(true);
		expect(getNormalizedCursorPoint()).toEqual({ cx: 0, cy: 0.32 });
		setLinuxCursorScreenPoint(null);
		const count = activeCursorSamples.length;
		sampleCursorPoint();
		expect(activeCursorSamples).toHaveLength(count);
		setLinuxCursorScreenPoint({ x: 1366, y: 192, space: "dip", updatedAt: Date.now() });
		setPortalDisplayId(null);
		expect(isWaylandPressInCapture()).toBe(false);
		expect(getNormalizedCursorPoint()).toBeNull();
	} finally {
		vi.unstubAllEnvs();
		vi.mocked(getScreen).mockReset();
		Object.defineProperty(process, "platform", { value: platform });
		setSelectedSource(null);
		setLinuxCursorScreenPoint(null);
	}
});

describe("cursor telemetry pause clock", () => {
	beforeEach(() => {
		writeFile.mockReset();
		rm.mockReset();
		setCursorCaptureStartTimeMs(1_000);
		clearActiveCursorTelemetry();
		setPendingCursorSamples([]);
		resetCursorCaptureClock();
	});

	it("keeps the next recording's clicks when a previous save finishes late", async () => {
		let finish!: () => void;
		writeFile.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		setPendingCursorSamples([{ timeMs: 10, cx: 0.1, cy: 0.2, interactionType: "click" }]);
		const first = persistPendingCursorTelemetry("/tmp/first.mp4");
		const next = [{ timeMs: 20, cx: 0.7, cy: 0.8, interactionType: "click" as const }];
		setPendingCursorSamples(next);
		finish();
		await first;
		await persistPendingCursorTelemetry("/tmp/second.mp4");
		expect(writeFile).toHaveBeenCalledTimes(2);
		expect(JSON.parse(writeFile.mock.calls[1][1]).samples).toEqual(next);
	});
	it("uses the press location when the Wayland release has no coordinates", () => {
		pushCursorSample(0.25, 0.75, 100, "click", undefined, 1);
		releaseWaylandButton(1, 1250);
		expect(activeCursorSamples.at(-1)).toMatchObject({
			cx: 0.25,
			cy: 0.75,
			timeMs: 250,
			interactionType: "mouseup",
		});
	});
	it("seals a held button at stop without sharing samples with the next recording", () => {
		pushCursorSample(0.1, 0.2, 10, "click", undefined, 1);
		const clock = vi.spyOn(Date, "now").mockReturnValue(1200);
		try {
			const batch = snapshotBrowserCursor();
			clearActiveCursorTelemetry();
			pushCursorSample(0.8, 0.9, 1, "move");
			expect(batch.map((point) => [point.interactionType, point.timeMs])).toEqual([
				["click", 10],
				["mouseup", 200],
			]);
		} finally {
			clock.mockRestore();
		}
	});
	it("drops evdev presses queued before resume", () => {
		pauseCursorCapture(1200);
		resumeCursorCapture(1700);
		expect(isCurrentWaylandEvent(1600)).toBe(false);
		expect(isCurrentWaylandEvent(1701)).toBe(true);
	});
	it("subtracts paused time from elapsed cursor timestamps", () => {
		expect(getCursorCaptureElapsedMs(1_120)).toBe(120);

		pauseCursorCapture(1_200);
		expect(getCursorCaptureElapsedMs(1_450)).toBe(200);

		resumeCursorCapture(1_700);
		expect(getCursorCaptureElapsedMs(1_900)).toBe(400);
	});

	it("retains zoom markers through pointer eviction, repeated snapshots and sidecar normalization", async () => {
		setIsCursorCaptureActive(false);
		expect(captureRecordingZoomMarker(1_050)).toBe(false);
		setIsCursorCaptureActive(true);
		try {
			expect(captureRecordingZoomMarker(1_100)).toBe(true);
			expect(captureRecordingZoomMarker(1_210)).toBe(true);
			pauseCursorCaptureAtBoundary(1_200);
			expect(captureRecordingZoomMarker(1_300)).toBe(false);
			resumeCursorCapture(1_500);
			for (let i = 0; i <= MAX_CURSOR_SAMPLES; i++) {
				pushCursorSample(0.5, 0.5, 210 + i);
			}
			expect(activeCursorSamples).toHaveLength(MAX_CURSOR_SAMPLES);
			snapshotCursorTelemetryForPersistence();
			// A marker may share a timestamp with the most recent pointer sample.
			expect(captureRecordingZoomMarker(1_510 + MAX_CURSOR_SAMPLES)).toBe(true);
			expect(captureRecordingZoomMarker(1_750)).toBe(true);
			snapshotCursorTelemetryForPersistence();
			clearActiveCursorTelemetry();
			snapshotCursorTelemetryForPersistence();
			await persistPendingCursorTelemetry("/tmp/recording.mp4");
			const saved = JSON.parse(writeFile.mock.calls[0][1]);
			const normalized = normalizeCursorTelemetrySamples(saved);
			expect(
				normalized.filter((sample) => sample.interactionType !== "manual-zoom"),
			).toHaveLength(MAX_CURSOR_SAMPLES);
			expect(
				normalized.filter((sample) => sample.interactionType === "manual-zoom"),
			).toMatchObject([
				{ timeMs: 100, interactionType: "manual-zoom" },
				{ timeMs: 210 + MAX_CURSOR_SAMPLES, interactionType: "manual-zoom" },
				{ timeMs: 450, interactionType: "manual-zoom" },
			]);
			expect(normalized.map((sample) => sample.timeMs)).toEqual(
				saved.samples.map((sample: { timeMs: number }) => sample.timeMs),
			);
		} finally {
			setIsCursorCaptureActive(false);
		}
	});

	it("keeps a newer recording's snapshot when an older sidecar write finishes", async () => {
		let finishWrite!: () => void;
		writeFile.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishWrite = resolve;
			}),
		);
		pushCursorSample(0.1, 0.1, 10);
		snapshotCursorTelemetryForPersistence();
		const older = persistPendingCursorTelemetry("/tmp/older.mp4");
		clearActiveCursorTelemetry();
		setPendingCursorSamples([]);
		pushCursorSample(0.9, 0.9, 20);
		snapshotCursorTelemetryForPersistence();
		finishWrite();
		await older;
		await persistPendingCursorTelemetry("/tmp/newer.mp4");
		expect(JSON.parse(writeFile.mock.calls[1][1]).samples).toMatchObject([
			{ cx: 0.9, cy: 0.9, timeMs: 20 },
		]);
	});

	it("ignores duplicate pause or resume transitions", () => {
		pauseCursorCapture(1_150);
		pauseCursorCapture(1_250);
		resumeCursorCapture(1_500);
		resumeCursorCapture(1_650);

		expect(getCursorCaptureElapsedMs(1_900)).toBe(550);
	});

	it("trims late typing samples at the same pause boundary as cursor events", () => {
		setActiveTypingSamples(
			[190, 200, 205].map((timeMs) => ({
				timeMs,
				cx: 0.5,
				cy: 0.5,
			})),
		);
		try {
			pauseCursorCaptureAtBoundary(1200);
			expect(activeTypingSamples.map((sample) => sample.timeMs)).toEqual([190, 200]);
		} finally {
			setActiveTypingSamples([]);
		}
	});

	it("drops cursor samples captured after the renderer pause boundary", () => {
		pushCursorSample(0.1, 0.1, 120, "move");
		pushCursorSample(0.2, 0.2, 205, "move");
		pushCursorSample(0.3, 0.3, 260, "move");

		pauseCursorCaptureAtBoundary(1_200);

		expect(getCursorCaptureElapsedMs(1_500)).toBe(200);
		expect(activeCursorSamples.map((sample) => sample.timeMs)).toEqual([120]);

		resumeCursorCapture(1_700);
		expect(getCursorCaptureElapsedMs(1_900)).toBe(400);
	});

	it("normalizes cursor telemetry samples before persisting them", async () => {
		const samples = normalizeCursorTelemetrySamples([
			{ timeMs: 30, cx: 2, cy: -1, interactionType: "click", cursorType: "pointer" },
			{ timeMs: -10, cx: Number.NaN, cy: 0.2, interactionType: "drag", cursorType: "ibeam" },
			{ timeMs: 10, cx: 0.25, cy: 0.75, interactionType: "move", cursorType: "text" },
		]);

		expect(samples).toEqual([
			{ timeMs: 0, cx: 0.5, cy: 0.2, interactionType: undefined, cursorType: undefined },
			{ timeMs: 10, cx: 0.25, cy: 0.75, interactionType: "move", cursorType: "text" },
			{ timeMs: 30, cx: 1, cy: 0, interactionType: "click", cursorType: "pointer" },
		]);

		await writeCursorTelemetry("/tmp/recording.mp4", samples);

		expect(writeFile).toHaveBeenCalledWith(
			"/tmp/recording.cursor.json",
			JSON.stringify(
				{
					version: CURSOR_TELEMETRY_VERSION,
					samples,
				},
				null,
				2,
			),
			"utf-8",
		);
		expect(rm).not.toHaveBeenCalled();
	});

	it("removes the sidecar when saving an empty cursor telemetry payload", async () => {
		await writeCursorTelemetry("/tmp/recording.mp4", []);

		expect(rm).toHaveBeenCalledWith("/tmp/recording.cursor.json", { force: true });
		expect(writeFile).not.toHaveBeenCalled();
	});

	it("preserves button identity through persistence and rejects invalid button values", async () => {
		pushCursorSample(0.2, 0.3, 100, "right-click", "arrow", 2);
		pushCursorSample(0.8, 0.6, 2000, "mouseup", "arrow", 2);
		await writeCursorTelemetry("/tmp/recording.mp4", activeCursorSamples);
		const saved = JSON.parse(writeFile.mock.calls[0][1]);
		expect(saved.samples.map((sample: { mouseButton: number }) => sample.mouseButton)).toEqual([
			2, 2,
		]);
		expect(
			normalizeCursorTelemetrySamples([{ timeMs: 0, cx: 0, cy: 0, mouseButton: 99 }])[0]
				.mouseButton,
		).toBeUndefined();
	});

	it("releases held buttons at pause so mouseup during the pause cannot leave a stuck effect", () => {
		pushCursorSample(0.1, 0.2, 100, "click", "arrow", 1);
		pauseCursorCaptureAtBoundary(1500);
		expect(activeCursorSamples.at(-1)).toMatchObject({
			timeMs: 500,
			interactionType: "mouseup",
			mouseButton: 1,
		});
	});
});

it("preserves Wayland cursor visibility transitions through the sidecar reader", () => {
	const samples = normalizeCursorTelemetrySamples({
		version: CURSOR_TELEMETRY_VERSION,
		samples: [
			{ timeMs: 0, cx: 0.2, cy: 0.3, cursorVisible: true },
			{ timeMs: 100, cx: 0.2, cy: 0.3, cursorVisible: false },
			{ timeMs: 150, cx: 0.2, cy: 0.3, cursorVisible: "true", interactionType: "mouseup" },
			{ timeMs: 200, cx: 0.5, cy: 0.6, cursorVisible: true },
		],
	});
	expect(samples.map(({ cursorVisible }) => cursorVisible)).toEqual([
		true,
		false,
		undefined,
		true,
	]);
	expect(samples[2]).toMatchObject({ interactionType: "mouseup" });
});

it("retains cursor visibility edges beyond the ordinary telemetry limit", () => {
	const position = { cx: 0.25, cy: 0.5 };
	const ordinary = Array.from({ length: MAX_CURSOR_SAMPLES + 1 }, (_, timeMs) => ({
		...position,
		timeMs: timeMs + 1,
	}));
	const hide = { ...position, timeMs: MAX_CURSOR_SAMPLES + 2, cursorVisible: false };
	const show = { ...position, timeMs: MAX_CURSOR_SAMPLES + 3, cursorVisible: true };
	const marker = {
		...position,
		timeMs: MAX_CURSOR_SAMPLES + 4,
		interactionType: "manual-zoom",
	};
	const samples = normalizeCursorTelemetrySamples([
		{ ...position, timeMs: 0, cursorVisible: true },
		...ordinary,
		hide,
		show,
		marker,
	]);
	expect(samples.map((sample) => sample.timeMs)).toEqual([
		0,
		...ordinary.slice(0, MAX_CURSOR_SAMPLES).map((sample) => sample.timeMs),
		hide.timeMs,
		show.timeMs,
		marker.timeMs,
	]);
	expect(samples.slice(-3)).toMatchObject([hide, show, marker]);
});

it("rejects legacy per-key files and malformed activity buckets", () => {
	const sample = { timeMs: 1000, cx: 0.2, cy: 0.3 };
	expect(normalizeTypingTelemetrySamples({ version: 1, samples: [sample] })).toEqual([]);
	for (const invalid of [
		{ ...sample, keyClass: "space" },
		{ ...sample, timeMs: 1123 },
		{ ...sample, cx: 0.123 },
	]) {
		expect(normalizeTypingTelemetrySamples({ version: 2, samples: [invalid] })).toEqual([]);
	}
	expect(normalizeTypingTelemetrySamples({ version: 2, samples: [sample] })).toEqual([sample]);
});
it.each([
	"browser",
	"native",
])("tracks the whole %s save before the typing file exists", async (mode) => {
	const video = "/tmp/late.mp4";
	let finish!: () => void;
	writeFile.mockReset().mockReturnValueOnce(
		new Promise<void>((resolve) => {
			finish = resolve;
		}),
	);
	const point = { cx: 0.1, cy: 0.3, timeMs: 1000 };
	setActiveTypingSamples([point]);
	setActiveCursorSamples([point]);
	setPendingTypingSamples([point]);
	setPendingCursorSamples([point]);
	try {
		const save =
			mode === "browser"
				? persistCursorSnapshot(video, snapshotBrowserCursor())
				: persistPendingCursorTelemetry(video);
		const pending = pendingTypingWrite(video);
		expect(pending).toBeDefined();
		finish();
		await pending;
		expect(writeFile.mock.calls[1][0]).toBe(video + ".typing.json");
		await save;
		expect(pendingTypingWrite(video)).toBeUndefined();
	} finally {
		finish();
		setActiveTypingSamples([]);
		setPendingTypingSamples([]);
		setPendingCursorSamples([]);
		clearActiveCursorTelemetry();
	}
});
it("saves only one coarse burst per second even when the sealed browser stream has no cursor samples", async () => {
	writeFile.mockReset();
	clearActiveCursorTelemetry();
	setActiveTypingSamples([]);
	setSelectedSource({ id: "screen:1:0", name: "Screen" });
	setCursorCaptureStartTimeMs(1000);
	setIsCursorCaptureActive(true);
	resetCursorCaptureClock();
	const now = vi.spyOn(Date, "now").mockReturnValue(2456);
	try {
		const hit = createTypingActivityListener();
		hit();
		hit();
		expect(activeTypingSamples).toEqual([]);
		for (let i = 0; i < 500; i++) hit();
		expect(activeTypingSamples).toHaveLength(1);
		const sealed = snapshotBrowserCursor();
		setActiveTypingSamples([]);
		expect(sealed).toHaveLength(0);
		await persistCursorSnapshot("/tmp/recording.mp4", sealed);
		const saved = JSON.parse(writeFile.mock.calls[0][1]);
		expect(saved).toEqual({
			version: 2,
			samples: [{ timeMs: 1000, cx: expect.any(Number), cy: expect.any(Number) }],
		});
	} finally {
		now.mockRestore();
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		setSelectedSource(null);
		resetCursorCaptureClock();
	}
});

it.each([
	2200, 2350,
])("rolls back only bursts confirmed after a same-second pause (threshold at %i)", (threshold) => {
	clearActiveCursorTelemetry();
	setActiveTypingSamples([]);
	setSelectedSource({ id: "screen:1:0", name: "Screen" });
	setCursorCaptureStartTimeMs(1000);
	setIsCursorCaptureActive(true);
	resetCursorCaptureClock();
	const now = vi.spyOn(Date, "now").mockReturnValue(2100);
	try {
		const hit = createTypingActivityListener();
		hit();
		hit();
		now.mockReturnValue(threshold);
		hit();
		expect(activeTypingSamples).toEqual([
			{ timeMs: 1000, cx: expect.any(Number), cy: expect.any(Number) },
		]);
		now.mockReturnValue(2400);
		pauseCursorCaptureAtBoundary(2250);
		expect(activeTypingSamples).toHaveLength(threshold <= 2250 ? 1 : 0);
		now.mockReturnValue(3100);
		resumeCursorCapture(3000);
		hit();
		hit();
		hit();
		expect(activeTypingSamples).toMatchObject([{ timeMs: 1000 }]);
	} finally {
		now.mockRestore();
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		setSelectedSource(null);
		resetCursorCaptureClock();
	}
});
it("recounts activity in a second rolled back by a late pause", () => {
	clearActiveCursorTelemetry();
	setActiveTypingSamples([]);
	setSelectedSource({ id: "screen:1:0", name: "Screen" });
	setCursorCaptureStartTimeMs(1000);
	setIsCursorCaptureActive(true);
	resetCursorCaptureClock();
	const now = vi.spyOn(Date, "now").mockReturnValue(2050);
	try {
		const hit = createTypingActivityListener();
		hit();
		hit();
		hit();
		expect(activeTypingSamples).toHaveLength(1);
		pauseCursorCaptureAtBoundary(1950);
		expect(activeTypingSamples).toEqual([]);
		now.mockReturnValue(3100);
		resumeCursorCapture(3000);
		hit();
		hit();
		expect(activeTypingSamples).toEqual([]);
		hit();
		expect(activeTypingSamples).toMatchObject([{ timeMs: 1000 }]);
	} finally {
		now.mockRestore();
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		setSelectedSource(null);
		resetCursorCaptureClock();
	}
});

it.each([
	true,
	false,
])("isolates a new browser stream from an older native mux (already saved: %s)", async (saved) => {
	writeFile.mockReset();
	setPendingCursorSamples([]);
	setPendingTypingSamples([]);
	clearActiveCursorTelemetry();
	const native = { timeMs: 1000, cx: 0.2, cy: 0.3 };
	const browser = { timeMs: 2000, cx: 0.8, cy: 0.7 };
	try {
		setIsCursorCaptureActive(true);
		setActiveCursorSamples([native]);
		setActiveTypingSamples([native]);
		snapshotCursorTelemetryForPersistence();
		if (saved) await persistPendingCursorTelemetry("/tmp/native.mp4");
		writeFile.mockClear();

		// Recovery can still have a pending snapshot, even if another stream is live.
		setIsCursorCaptureActive(true, true);
		setActiveCursorSamples([browser]);
		setActiveTypingSamples([browser]);
		snapshotCursorTelemetryForPersistence();
		await persistPendingCursorTelemetry("/tmp/native.mp4");
		expect(writeFile).toHaveBeenCalledTimes(saved ? 0 : 2);
		for (const [, data] of writeFile.mock.calls)
			expect(JSON.parse(data).samples).toEqual([native]);

		writeFile.mockClear();
		const sealed = snapshotBrowserCursor();
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		clearActiveCursorTelemetry();
		await persistCursorSnapshot("/tmp/browser.mp4", sealed);
		expect(writeFile).toHaveBeenCalledTimes(2);
		for (const [, data] of writeFile.mock.calls)
			expect(JSON.parse(data).samples).toEqual([browser]);
	} finally {
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		clearActiveCursorTelemetry();
		setPendingCursorSamples([]);
		setPendingTypingSamples([]);
	}
});

it("retains only recognized commands during active unpaused recording", () => {
	clearActiveCursorTelemetry();
	resetCursorCaptureClock();
	try {
		setIsCursorCaptureActive(false);
		captureShortcut("paste", "Cmd");
		setIsCursorCaptureActive(true);
		setCursorCaptureStartTimeMs(Date.now() - 1000);
		captureShortcut("a", "Cmd");
		captureShortcut("constructor", "Ctrl");
		captureShortcut("copy", "Cmd");
		captureShortcut("copy", "Cmd");
		captureShortcut("Escape", "Cmd");
		captureShortcut("Enter", "Ctrl");
		captureShortcut("Space", "Ctrl");
		captureShortcut("CapsLockOff", "Cmd");
		captureShortcut("CapsLockOff", "Cmd");
		captureShortcut("CapsLockOn", "Ctrl");
		pauseCursorCapture(Date.now());
		captureShortcut("CapsLockOff", "Cmd");
		captureShortcut("Tab", "Cmd");
		captureShortcut("print", "Cmd");
		const items = normalizeCursorTelemetrySamples(snapshotBrowserCursor());
		expect(items.map((p) => p.shortcut)).toEqual([
			{ command: "copy", primary: "Cmd" },
			{ command: "Escape", primary: "None" },
			{ command: "Enter", primary: "None" },
			{ command: "CapsLockOff", primary: "None" },
			{ command: "CapsLockOn", primary: "None" },
		]);
	} finally {
		setIsCursorCaptureActive(false);
		clearActiveCursorTelemetry();
		resetCursorCaptureClock();
	}
});

it("keeps command labels out of coarse typing activity when both are enabled", async () => {
	writeFile.mockReset();
	clearActiveCursorTelemetry();
	resetCursorCaptureClock();
	setIsCursorCaptureActive(true, true);
	setCursorCaptureStartTimeMs(Date.now() - 1000);
	const point = { timeMs: 1000, cx: 0.3, cy: 0.6 };
	setActiveTypingSamples([point]);
	try {
		captureShortcut("copy", "Ctrl");
		const sealed = snapshotBrowserCursor();
		setActiveTypingSamples([]);
		clearActiveCursorTelemetry();
		await persistCursorSnapshot("/tmp/combined.mp4", sealed);
		expect(JSON.parse(writeFile.mock.calls[0][1]).samples).toMatchObject([
			{ shortcut: { command: "copy", primary: "Ctrl" } },
		]);
		expect(JSON.parse(writeFile.mock.calls[1][1]).samples).toEqual([point]);
	} finally {
		setIsCursorCaptureActive(false);
		setActiveTypingSamples([]);
		clearActiveCursorTelemetry();
		resetCursorCaptureClock();
	}
});
