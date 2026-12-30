import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECORD_SHORTCUTS_SETTING } from "../../../src/shared/recordingShortcuts";
import { readAppSettingsStoreWithStatus } from "../../appSettingsStore";
import { startInteractionCapture } from "../cursor/interaction";
import { startNativeCursorMonitor } from "../cursor/monitor";
import { setRecordingDrawingShortcutActive } from "../recording/drawingOverlay";

vi.mock("../../appSettingsStore", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../appSettingsStore")>()),
	readAppSettingsStoreWithStatus: vi.fn(() => ({ success: true, store: {} })),
}));

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	listeners: new Map<string, (...args: unknown[]) => unknown>(),
	trusted: vi.fn(() => true),
	acquire: vi.fn(() => true),
	release: vi.fn(),
	broadcast: vi.fn(),
	getWindows: vi.fn(),
	showCursor: vi.fn(),
	stopTelemetry: vi.fn(),
	startTelemetry: vi.fn(),
	recoverWindows: vi.fn(),
}));

vi.mock("electron", () => ({
	app: {
		requestSingleInstanceLock: mocks.acquire,
		releaseSingleInstanceLock: mocks.release,
		getPath: () => "/recordly-test",
		getAppPath: () => "/recordly-test",
	},
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
			if (mocks.handlers.has(channel)) throw new Error(`Duplicate channel: ${channel}`);
			mocks.handlers.set(channel, handler);
		},
		on: (channel: string, listener: (...args: unknown[]) => unknown) =>
			mocks.listeners.set(channel, listener),
	},
	BrowserWindow: { getAllWindows: mocks.getWindows },
	dialog: { showMessageBox: vi.fn() },
	shell: { showItemInFolder: vi.fn(), openExternal: vi.fn() },
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: mocks.trusted }));

vi.mock("../../windows", () => ({
	beginHudCaptureProtection: vi.fn(),
	getHudOverlayCaptureProtectionEnabled: () => false,
	showAreaRecordingBorder: vi.fn(),
	hideAreaRecordingBorder: vi.fn(),
}));
vi.mock("./sources", () => ({ bringSelectedWindowForward: vi.fn() }));
vi.mock("../../cursorHider", () => ({ showCursor: mocks.showCursor }));
vi.mock("../recording/focus", () => ({
	recordingFocus: { start: vi.fn(), stop: vi.fn() },
}));
vi.mock("../recording/zoomShortcut", () => ({
	setRecordingZoomShortcutActive: vi.fn(),
}));
vi.mock("../recording/drawingOverlay", () => ({
	closeDrawingOverlay: vi.fn(),
	retryPendingDrawings: vi.fn(),
	setRecordingDrawingShortcutActive: vi.fn(),
}));
vi.mock("../cursor/telemetry", () => ({
	stopCursorCapture: mocks.stopTelemetry,
	startCursorSampling: mocks.startTelemetry,
	clearActiveCursorTelemetry: vi.fn(),
	clearPendingRecordingDrawings: vi.fn(),
	resetCursorCaptureClock: vi.fn(),
	sampleCursorPoint: vi.fn(),
	snapshotBrowserCursor: vi.fn(() => []),
	snapshotCursorTelemetryForPersistence: vi.fn(),
	persistPendingCursorTelemetry: vi.fn(),
	normalizeCursorTelemetrySamples: vi.fn(),
	pauseCursorCaptureAtBoundary: vi.fn(),
	resumeCursorCapture: vi.fn(),
	writeCursorTelemetry: vi.fn(),
}));
vi.mock("../cursor/interaction", () => ({
	startInteractionCapture: vi.fn(),
	stopInteractionCapture: vi.fn(),
}));
vi.mock("../cursor/bounds", () => ({
	startWindowBoundsCapture: vi.fn(),
	stopWindowBoundsCapture: vi.fn(),
}));
vi.mock("../cursor/monitor", () => ({
	startNativeCursorMonitor: vi.fn(),
	stopNativeCursorMonitor: vi.fn(),
}));
vi.mock("../project/manager", () => ({
	rememberApprovedLocalReadPath: vi.fn(),
}));
vi.mock("../ffmpeg/binary", () => ({
	getFfmpegBinaryPath: () => "/ffmpeg-test",
}));
const isLinuxPortalActive = vi.hoisted(() => vi.fn(() => false));
vi.mock("../recording/linuxPortal", async () => {
	const actual = await vi.importActual<typeof import("../recording/linuxPortal")>(
		"../recording/linuxPortal",
	);
	return {
		...actual,
		isLinuxPortalCaptureActive: isLinuxPortalActive,
	};
});
const hyprland = vi.hoisted(() => ({
	available: vi.fn(() => false),
	windowMatchesFrame: vi.fn(async () => false),
}));
vi.mock("../cursor/linuxWaylandPointer", () => ({
	isLinuxWaylandPointerCaptureAvailable: hyprland.available,
	hyprlandWindowMatchesFrame: hyprland.windowMatchesFrame,
}));
vi.mock("../utils", async () => {
	const actual = await vi.importActual<typeof import("../utils")>("../utils");
	return {
		...actual,
		getScreen: () => ({
			getAllDisplays: () => [{ id: 7, bounds: { width: 1366, height: 768 }, scaleFactor: 1 }],
		}),
	};
});
vi.mock("../recording/windows", () => ({
	isNativeWindowsCaptureAvailable: vi.fn(),
	recoverNativeWindowsCaptureOutput: mocks.recoverWindows,
	attachWindowsCaptureLifecycle: vi.fn(),
	waitForWindowsCaptureStart: vi.fn(),
	waitForWindowsCaptureStop: vi.fn(),
	muxNativeWindowsVideoWithAudio: vi.fn(),
}));

import { snapshotBrowserCursor, snapshotCursorTelemetryForPersistence } from "../cursor/telemetry";
import { RecordingFileStreams } from "../recording/recordingFileStreams";
import {
	activeCursorSamples,
	beginPortalPicker,
	cursorCaptureStartTimeMs,
	isCursorCaptureActive,
	portalDisplayId,
	portalMonitorActive,
	setActiveCursorSamples,
	setCurrentVideoPath,
	setIsCursorCaptureActive,
	setSelectedSource,
	setWindowsNativeCaptureActive,
	setWindowsPendingVideoPath,
} from "../state";
import { registerRecordingHandlers } from "./recording";

const platform = process.platform;
const invoke = (channel: string, ...args: unknown[]) => mocks.handlers.get(channel)!(...args);
const sender = () => Object.assign(new EventEmitter(), { id: 42 });
const openWindow = () => ({
	isDestroyed: () => false,
	webContents: { isDestroyed: () => false, send: mocks.broadcast },
});

describe("recording IPC composition", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.handlers.clear();
		mocks.listeners.clear();
		mocks.trusted.mockReturnValue(true);
		mocks.acquire.mockReturnValue(true);
		mocks.getWindows.mockReturnValue([openWindow()]);
		setSelectedSource(null);
		setCurrentVideoPath(null);
		setWindowsPendingVideoPath(null);
		setWindowsNativeCaptureActive(false);
		setIsCursorCaptureActive(false);
		Object.defineProperty(process, "platform", { value: "linux" });
	});
	afterEach(() => Object.defineProperty(process, "platform", { value: platform }));

	it("seals only the matching screen stream and ignores delayed duplicate stops", () => {
		const bind = vi
			.spyOn(RecordingFileStreams.prototype, "bindCursor")
			.mockImplementation((_id, _owner, collect) => () => {
				collect();
			});
		try {
			registerRecordingHandlers();
			const event = { sender: sender() };
			expect(() => invoke("set-recording-state", event, true, 1000, true, "bad")).toThrow();
			for (const id of ["first", "second"]) {
				invoke("reserve-recording-session", event);
				beginPortalPicker(event.sender.id)?.("7");
				invoke("set-recording-state", event, true, 1000, { width: 1366, height: 768 }, id);
				expect(portalMonitorActive).toBe(true);
				if (id === "second") {
					invoke("set-recording-state", event, false, undefined, undefined, "first");
					expect(isCursorCaptureActive).toBe(true);
				}
				invoke("set-recording-state", event, false, undefined, undefined, id);
				expect(portalMonitorActive).toBe(false);
			}
			expect(snapshotBrowserCursor).toHaveBeenCalledTimes(2);
			expect(snapshotCursorTelemetryForPersistence).not.toHaveBeenCalled();
		} finally {
			bind.mockRestore();
		}
	});
	it("registers every recording route once without acquiring hardware or ownership", () => {
		registerRecordingHandlers();
		expect([...mocks.handlers.keys()].sort()).toEqual(
			[
				"append-recording-file-stream",
				"begin-windows-recording-cursor-capture",
				"can-track-portal-frame",
				"close-recording-file-stream",
				"discard-recording-file-stream",
				"get-cursor-telemetry",
				"get-last-native-capture-diagnostics",
				"get-recorded-video-path",
				"get-system-cursor-assets",
				"get-video-audio-fallback-paths",
				"is-native-linux-portal-capture-available",
				"is-native-windows-capture-available",
				"mux-native-windows-recording",
				"open-recording-file-stream",
				"pause-cursor-capture",
				"pause-native-screen-recording",
				"recover-native-screen-recording",
				"recover-recording-owner",
				"reserve-recording-session",
				"resume-cursor-capture",
				"resume-native-screen-recording",
				"set-cursor-telemetry",
				"set-recording-state",
				"start-ffmpeg-recording",
				"start-native-screen-recording",
				"stop-ffmpeg-recording",
				"stop-native-screen-recording",
				"store-microphone-sidecar",
				"store-recorded-video",
			].sort(),
		);
		expect([...mocks.listeners.keys()]).toEqual(["recording-startup-finished"]);
		expect(mocks.acquire).not.toHaveBeenCalled();
		expect(mocks.startTelemetry).not.toHaveBeenCalled();
	});

	it("keeps reservation ownership until the matching startup token is released", () => {
		registerRecordingHandlers();
		const event = { sender: sender() };
		const reserved = invoke("reserve-recording-session", event) as {
			success: boolean;
			token: string;
		};
		expect(reserved).toMatchObject({
			success: true,
			token: expect.any(String),
		});
		mocks.listeners.get("recording-startup-finished")!(event, "different-token");
		expect(invoke("reserve-recording-session", event)).toMatchObject({
			success: false,
		});
		expect(mocks.release).not.toHaveBeenCalled();
		mocks.listeners.get("recording-startup-finished")!(event, reserved.token);
		expect(invoke("reserve-recording-session", event)).toMatchObject({
			success: true,
		});
		expect(mocks.acquire).not.toHaveBeenCalled();
		expect(mocks.release).not.toHaveBeenCalled();
	});

	it("lets separate main processes reserve sessions even when the OS app lock is unavailable", () => {
		mocks.acquire.mockReturnValue(false);
		registerRecordingHandlers();
		const reserveFirst = mocks.handlers.get("reserve-recording-session")!;
		// Simulate the independent IPC registry in another main process.
		mocks.handlers.clear();
		mocks.listeners.clear();
		registerRecordingHandlers();
		const reserveSecond = mocks.handlers.get("reserve-recording-session")!;
		const event = { sender: sender() };
		expect(reserveFirst(event)).toMatchObject({ success: true });
		expect(reserveSecond(event)).toMatchObject({ success: true });
		expect(reserveFirst(event)).toMatchObject({ success: false });
		expect(reserveSecond(event)).toMatchObject({ success: false });
		expect(mocks.acquire).not.toHaveBeenCalled();
		expect(mocks.release).not.toHaveBeenCalled();
	});

	it("retains trust checks at reservation, capture, state and file boundaries", async () => {
		registerRecordingHandlers();
		mocks.trusted.mockReturnValue(false);
		const event = { sender: sender() };
		for (const channel of [
			"reserve-recording-session",
			"start-native-screen-recording",
			"stop-native-screen-recording",
			"recover-recording-owner",
			"set-recording-state",
			"begin-windows-recording-cursor-capture",
		]) {
			expect(() => invoke(channel, event, true)).toThrow(/caller/);
		}
		expect(await invoke("can-track-portal-frame", event, true)).toBe(false);
		await expect(
			invoke("open-recording-file-stream", event, "recording.webm", "video/webm"),
		).resolves.toMatchObject({
			success: false,
			error: expect.stringContaining("Untrusted"),
		});
		expect(mocks.acquire).not.toHaveBeenCalled();
	});

	it.each([
		[{ success: true, store: {} }, true],
		[{ success: true, store: { [RECORD_SHORTCUTS_SETTING]: false } }, false],
		[{ success: true, store: { [RECORD_SHORTCUTS_SETTING]: true } }, true],
		[{ success: true, store: { [RECORD_SHORTCUTS_SETTING]: "false" } }, false],
		[{ success: false }, false],
	] as const)("respects shortcut preferences when recording starts (%j)", (settings, enabled) => {
		vi.mocked(readAppSettingsStoreWithStatus).mockReturnValueOnce(settings);
		registerRecordingHandlers();
		const event = { sender: sender() };
		invoke("set-recording-state", event, true);
		try {
			expect(startNativeCursorMonitor).toHaveBeenLastCalledWith(enabled);
			expect(startInteractionCapture).toHaveBeenLastCalledWith(enabled);
		} finally {
			invoke("set-recording-state", event, false);
		}
	});

	it("uses live source state and preserves cursor cleanup and broadcasts", () => {
		const changed = vi.fn();
		registerRecordingHandlers(changed);
		const event = { sender: sender() };
		setSelectedSource({ id: "screen:1:0", name: "First screen" });
		invoke("set-recording-state", event, true);
		expect(isCursorCaptureActive).toBe(true);
		expect(mocks.startTelemetry).toHaveBeenCalledOnce();
		expect(changed).toHaveBeenLastCalledWith(true, "First screen");
		setSelectedSource({ id: "screen:2:0", name: "Second screen" });
		invoke("set-recording-state", event, false);
		expect(isCursorCaptureActive).toBe(false);
		expect(mocks.showCursor).toHaveBeenCalledOnce();
		expect(changed).toHaveBeenLastCalledWith(false, "Second screen");
		expect(mocks.broadcast).toHaveBeenLastCalledWith("recording-state-changed", {
			recording: false,
			sourceName: "Second screen",
		});
	});

	it("announces a stopped recording when a closing window has already lost its contents", () => {
		const closingSend = vi.fn(() => {
			throw new TypeError("Object has been destroyed");
		});
		mocks.getWindows.mockReturnValue([
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => true, send: closingSend },
			},
			openWindow(),
		]);
		const onRecordingStateChange = vi.fn();
		registerRecordingHandlers(onRecordingStateChange);

		invoke("set-recording-state", { sender: sender() }, false);

		expect(closingSend).not.toHaveBeenCalled();
		expect(mocks.broadcast).toHaveBeenCalledWith("recording-state-changed", {
			recording: false,
			sourceName: "Screen",
		});
		expect(onRecordingStateChange).toHaveBeenCalledWith(false, "Screen");
	});
	it.each([
		["linux", false],
		["darwin", true],
		["win32", true],
	] as const)("gates draw mode on display capture protection on %s", (os, available) => {
		Object.defineProperty(process, "platform", { value: os });
		registerRecordingHandlers();
		const event = { sender: sender() };
		setSelectedSource({ id: "screen:1:0", name: "Display" });
		invoke("set-recording-state", event, true);
		expect(setRecordingDrawingShortcutActive).toHaveBeenCalledWith(true, available);
		invoke("set-recording-state", event, false);
	});

	it("skips Electron cursor telemetry polling while native Linux portal capture is active", () => {
		const changed = vi.fn();
		registerRecordingHandlers(changed);
		const event = { sender: sender() };
		setSelectedSource({ id: "screen:1:0", name: "GNOME Portal" });
		isLinuxPortalActive.mockReturnValue(true);
		try {
			invoke("set-recording-state", event, true);
			expect(isCursorCaptureActive).toBe(false);
			expect(mocks.startTelemetry).not.toHaveBeenCalled();
			expect(changed).toHaveBeenLastCalledWith(true, "GNOME Portal");
			expect(mocks.broadcast).toHaveBeenLastCalledWith("recording-state-changed", {
				recording: true,
				sourceName: "GNOME Portal",
			});
			invoke("set-recording-state", event, false);
			expect(mocks.showCursor).toHaveBeenCalledOnce();
			expect(changed).toHaveBeenLastCalledWith(false, "GNOME Portal");
		} finally {
			isLinuxPortalActive.mockReturnValue(false);
		}
	});

	it.each([
		[8000, 8000],
		[undefined, 10000],
		[11000, 10000],
		[-1, 10000],
		["8000", 10000],
	])("uses the passed browser recording origin %s when valid", (origin, expected) => {
		vi.spyOn(Date, "now").mockReturnValue(10000);
		try {
			registerRecordingHandlers();
			const event = { sender: sender() };
			setSelectedSource({ id: "screen:linux-portal", name: "Wayland display" });
			invoke("set-recording-state", event, true, origin);
			expect(cursorCaptureStartTimeMs).toBe(expected);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it.each([
		[false, true],
		[true, false],
	])("on Hyprland, a frame that a window also matches (%s) keeps pointer capture %s", async (windowSized, active) => {
		hyprland.available.mockReturnValue(true);
		vi.spyOn(RecordingFileStreams.prototype, "bindCursor").mockReturnValue(() => {});
		hyprland.windowMatchesFrame.mockResolvedValue(windowSized);
		registerRecordingHandlers();
		const event = { sender: sender() };
		invoke("reserve-recording-session", event);
		beginPortalPicker(event.sender.id)?.("7");
		const frame = { width: 1366, height: 768 };
		expect(await invoke("can-track-portal-frame", event, frame)).toBe(active);
		await invoke("set-recording-state", event, true, 1000, frame, "screen-stream");
		expect(hyprland.windowMatchesFrame).toHaveBeenCalledWith(frame);
		expect(portalMonitorActive).toBe(active);
		expect(portalDisplayId).toBe(active ? "7" : null);
		expect(isCursorCaptureActive).toBe(true);
		invoke("set-recording-state", event, false, undefined, undefined, "screen-stream");
		hyprland.available.mockReturnValue(false);
		vi.restoreAllMocks();
	});

	it.each([
		["a stop", false],
		["owner loss", false],
		["a rejected call from another renderer", true],
	] as const)("a Hyprland start pending its window check after %s applies: %s", async (interruption, applies) => {
		hyprland.available.mockReturnValue(true);
		vi.spyOn(RecordingFileStreams.prototype, "bindCursor").mockReturnValue(() => {});
		let finishCheck = (_windowSized: boolean) => {};
		hyprland.windowMatchesFrame.mockReturnValue(
			new Promise((resolve) => {
				finishCheck = resolve;
			}),
		);
		try {
			registerRecordingHandlers();
			const event = { sender: sender() };
			invoke("reserve-recording-session", event);
			beginPortalPicker(event.sender.id)?.("7");
			const start = invoke(
				"set-recording-state",
				event,
				true,
				1000,
				{ width: 1366, height: 768 },
				"screen-stream",
			);
			if (interruption === "a stop")
				invoke("set-recording-state", event, false, undefined, undefined, "screen-stream");
			else if (interruption === "owner loss") event.sender.emit("destroyed");
			else
				expect(() =>
					invoke("set-recording-state", { sender: { id: 99 } }, false),
				).toThrow();
			finishCheck(false);
			await start;
			expect(isCursorCaptureActive).toBe(applies);
			expect(portalMonitorActive).toBe(applies);
			if (applies)
				invoke("set-recording-state", event, false, undefined, undefined, "screen-stream");
		} finally {
			hyprland.available.mockReturnValue(false);
			vi.restoreAllMocks();
		}
	});

	it("protects a Linux portal recording from another renderer", () => {
		Object.defineProperty(process, "platform", { value: "linux" });
		registerRecordingHandlers();
		const event = { sender: sender() };
		invoke("reserve-recording-session", event);
		expect(() =>
			invoke(
				"set-recording-state",
				{ sender: { id: event.sender.id + 1 } },
				true,
				1000,
				true,
			),
		).toThrow(/caller/);
	});
	it("keeps Windows cursor samples captured while the microphone is starting", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		registerRecordingHandlers();
		const event = { sender: sender() };
		const channel = "begin-windows-recording-cursor-capture";
		invoke("reserve-recording-session", event);
		invoke(channel, event);
		expect(mocks.startTelemetry).not.toHaveBeenCalled();
		setWindowsNativeCaptureActive(true);
		expect(() => invoke(channel, { sender: { id: 99 } })).toThrow(/caller/);
		invoke(channel, event);
		invoke(channel, event);
		expect(isCursorCaptureActive).toBe(true);
		expect(mocks.startTelemetry).toHaveBeenCalledOnce();
		expect(mocks.broadcast).not.toHaveBeenCalled();
		const startedAt = cursorCaptureStartTimeMs;
		const point = { timeMs: 300, cx: 0.5, cy: 0.5, interactionType: "move" as const };
		setActiveCursorSamples([point]);
		invoke("set-recording-state", event, true);
		expect(mocks.startTelemetry).toHaveBeenCalledOnce();
		expect(cursorCaptureStartTimeMs).toBe(startedAt);
		expect(activeCursorSamples).toEqual([point]);
		invoke("set-recording-state", event, false);
		expect(isCursorCaptureActive).toBe(false);
	});

	it("shares a Windows interrupted-recovery failure across repeated requests", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		mocks.recoverWindows.mockResolvedValue({
			success: false,
			message: "No recoverable take",
		});
		registerRecordingHandlers();
		const first = invoke("recover-native-screen-recording");
		const second = invoke("recover-native-screen-recording");
		await expect(first).resolves.toMatchObject({
			success: false,
			message: "No recoverable take",
		});
		await expect(second).resolves.toMatchObject({
			success: false,
			message: "No recoverable take",
		});
		expect(mocks.recoverWindows).toHaveBeenCalledOnce();
	});

	it("rejects untrusted recovery callers before touching native output", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		mocks.trusted.mockReturnValue(false);
		registerRecordingHandlers();
		await expect(
			invoke("recover-native-screen-recording", { sender: sender() }),
		).rejects.toThrow("Untrusted recording caller");
		expect(mocks.recoverWindows).not.toHaveBeenCalled();
	});

	it("retries a failed Windows recovery when a later request has new output evidence", async () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		mocks.recoverWindows
			.mockResolvedValueOnce({ success: false, message: "Still closing" })
			.mockResolvedValueOnce({ success: false, message: "Closed but invalid" });
		registerRecordingHandlers();
		await expect(invoke("recover-native-screen-recording")).resolves.toMatchObject({
			message: "Still closing",
		});
		await expect(invoke("recover-native-screen-recording")).resolves.toMatchObject({
			message: "Closed but invalid",
		});
		expect(mocks.recoverWindows).toHaveBeenCalledTimes(2);
	});

	it("rejects unsupported streamed formats before filesystem access", async () => {
		registerRecordingHandlers();
		await expect(
			invoke(
				"open-recording-file-stream",
				{ sender: sender() },
				"recording.mp4",
				"video/mp4",
			),
		).resolves.toMatchObject({
			success: false,
			error: expect.stringContaining("Only WebM"),
		});
		await expect(
			invoke("append-recording-file-stream", { sender: sender() }, "id", "invalid"),
		).resolves.toMatchObject({
			success: false,
			error: expect.stringContaining("Invalid recording chunk"),
		});
	});
});
