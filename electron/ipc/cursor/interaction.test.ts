import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
	app: {
		getPath: vi.fn(() => "/tmp"),
		setPath: vi.fn(),
		isReady: vi.fn(() => true),
	},
}));

vi.mock("../../windows", () => ({
	getHudOverlayInteractiveBounds: vi.fn(),
	getHudOverlayWindow: vi.fn(() => ({
		isVisible: () => true,
		isMinimized: () => false,
	})),
}));

vi.mock("../utils", () => ({
	getScreen: vi.fn(),
}));

vi.mock("./telemetry", () => ({
	getCursorCaptureElapsedMs: (ms?: number) => ms ?? 42,
	getCursorScreenPoint: vi.fn(),
	getNormalizedCursorPoint: () => ({ cx: 0.2, cy: 0.3 }),
	isCursorCapturePaused: () => false,
	pushCursorSample: vi.fn(),
	captureShortcut: vi.fn(),
}));

import { getHudOverlayInteractiveBounds } from "../../windows";
import { setIsCursorCaptureActive, setLastLeftClick } from "../state";
import {
	createCommandListener,
	recordCursorMouseDown,
	repairBundledUiohookBinaryForCurrentArch,
	shouldStartGlobalInteractionHook,
} from "./interaction";
import { captureShortcut, getCursorScreenPoint, pushCursorSample } from "./telemetry";

describe("recordCursorMouseDown with recording overlays", () => {
	afterEach(() => {
		setIsCursorCaptureActive(false);
		setLastLeftClick(null);
		vi.clearAllMocks();
	});

	it("does not rewind the double-click interval when a touch arrives late", () => {
		setIsCursorCaptureActive(true);
		recordCursorMouseDown(1, 1100);
		recordCursorMouseDown(1, 1000);
		recordCursorMouseDown(1, 1400);
		expect(pushCursorSample).toHaveBeenLastCalledWith(
			0.2,
			0.3,
			1400,
			"double-click",
			undefined,
			1,
		);
	});
	it("keeps delayed clicks 400 ms apart distinct", () => {
		setIsCursorCaptureActive(true);
		recordCursorMouseDown(1, 1000);
		recordCursorMouseDown(1, 1400);
		expect(pushCursorSample).toHaveBeenLastCalledWith(0.2, 0.3, 1400, "click", undefined, 1);
	});
	it("skips clicks on the HUD and webcam preview and records clicks outside both", () => {
		setIsCursorCaptureActive(true);
		setLastLeftClick(null);
		vi.mocked(getHudOverlayInteractiveBounds).mockReturnValue([
			{ left: 100, top: 100, right: 400, bottom: 150 },
			{ left: 450, top: 200, right: 550, bottom: 300 },
		]);
		vi.mocked(getCursorScreenPoint)
			.mockReturnValueOnce({ x: 200, y: 125 })
			.mockReturnValueOnce({ x: 500, y: 250 })
			.mockReturnValueOnce({ x: 425, y: 180 });

		recordCursorMouseDown(1);
		recordCursorMouseDown(1);
		expect(pushCursorSample).not.toHaveBeenCalled();

		recordCursorMouseDown(1);
		expect(pushCursorSample).toHaveBeenCalledExactlyOnceWith(
			0.2,
			0.3,
			42,
			"click",
			undefined,
			1,
		);
	});
});

describe("shouldStartGlobalInteractionHook", () => {
	it("does not start the synchronous uiohook event tap on macOS", () => {
		expect(shouldStartGlobalInteractionHook("darwin")).toBe(false);
	});

	it("keeps global interaction capture enabled on Windows and on an X11 display", () => {
		expect(shouldStartGlobalInteractionHook("win32", {})).toBe(true);
		expect(shouldStartGlobalInteractionHook("linux", { DISPLAY: ":0" })).toBe(true);
		expect(
			shouldStartGlobalInteractionHook("linux", {
				XDG_SESSION_TYPE: "x11",
				DISPLAY: ":0",
				WAYLAND_DISPLAY: "wayland-0",
			}),
		).toBe(true);
	});

	it.each([
		{ XDG_SESSION_TYPE: "wayland" },
		{ XDG_SESSION_TYPE: "wayland", DISPLAY: ":0" },
		{ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" },
		{ XDG_SESSION_TYPE: "x11" },
		{},
	])("skips the global X11 hook without an X11 session and display: %j", (env) => {
		expect(shouldStartGlobalInteractionHook("linux", env)).toBe(false);
	});
});

describe("repairBundledUiohookBinaryForCurrentArch", () => {
	const tempRoots: string[] = [];

	afterEach(async () => {
		await Promise.all(
			tempRoots
				.splice(0)
				.map((tempRoot) => fs.rm(tempRoot, { recursive: true, force: true })),
		);
	});

	it("promotes the bundled darwin-arm64 prebuild over a stale incompatible build", async () => {
		const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-uiohook-"));
		tempRoots.push(tempRoot);

		const packageRoot = path.join(tempRoot, "uiohook-napi");
		const prebuildPath = path.join(packageRoot, "prebuilds", "darwin-arm64", "node.napi.node");
		const buildPath = path.join(packageRoot, "build", "Release", "uiohook_napi.node");
		await fs.mkdir(path.dirname(prebuildPath), { recursive: true });
		await fs.mkdir(path.dirname(buildPath), { recursive: true });
		await fs.writeFile(prebuildPath, "arm64-prebuild");
		await fs.writeFile(buildPath, "x64-build");

		const log = vi.fn();
		const repaired = repairBundledUiohookBinaryForCurrentArch(
			Object.assign(
				new Error(
					"mach-o file, but is an incompatible architecture (have 'x86_64', need 'arm64')",
				),
				{
					code: "ERR_DLOPEN_FAILED",
				},
			),
			{ packageRoot, platform: "darwin", arch: "arm64", log },
		);

		expect(repaired).toBe(true);
		expect(await fs.readFile(buildPath, "utf8")).toBe("arm64-prebuild");
		expect(log).toHaveBeenCalledWith(
			"[CursorTelemetry] Repaired stale uiohook-napi binary using bundled darwin-arm64 prebuild.",
		);
	});

	it("does not rewrite binaries for unrelated load failures", async () => {
		const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-uiohook-"));
		tempRoots.push(tempRoot);

		const packageRoot = path.join(tempRoot, "uiohook-napi");
		const buildPath = path.join(packageRoot, "build", "Release", "uiohook_napi.node");
		await fs.mkdir(path.dirname(buildPath), { recursive: true });
		await fs.writeFile(buildPath, "existing-build");

		const repaired = repairBundledUiohookBinaryForCurrentArch(
			Object.assign(new Error("some other dlopen failure"), {
				code: "ERR_DLOPEN_FAILED",
			}),
			{ packageRoot, platform: "darwin", arch: "arm64" },
		);

		expect(repaired).toBe(false);
		expect(await fs.readFile(buildPath, "utf8")).toBe("existing-build");
	});
});

it("excludes ordinary typing, Shift, AltGr, single keys and unlisted chords", () => {
	const { keydown: handler, keyup } = createCommandListener({ C: 1, P: 2 });
	setIsCursorCaptureActive(true);
	try {
		for (const event of [
			{ keycode: 1 },
			{ keycode: 1, shiftKey: true },
			{ keycode: 1, altKey: true, ctrlKey: true },
			{ keycode: 1, ctrlKey: true, shiftKey: true },
			{ keycode: 99, ctrlKey: true },
		]) {
			handler(event);
			keyup(event);
		}
		expect(captureShortcut).not.toHaveBeenCalled();
		handler({ keycode: 1, ctrlKey: true });
		handler({ keycode: 2, ctrlKey: true, shiftKey: true });
		expect(vi.mocked(captureShortcut).mock.calls).toEqual([
			["copy", "Ctrl"],
			["palette", "Ctrl"],
		]);
	} finally {
		setIsCursorCaptureActive(false);
	}
});

it("accepts standalone navigation keys but excludes typing and modified navigation", () => {
	vi.mocked(captureShortcut).mockClear();
	const { keydown: handler, keyup } = createCommandListener({
		Escape: 1,
		Enter: 28,
		NumpadEnter: 3612,
		ArrowLeft: 57419,
		Tab: 15,
		A: 30,
		Space: 57,
	});
	setIsCursorCaptureActive(true);
	try {
		for (const keycode of [1, 28, 3612, 57419, 15, 30, 57, 2, 14]) {
			handler({ keycode });
			keyup({ keycode });
		}
		for (const modifier of ["ctrlKey", "altKey", "metaKey", "shiftKey"])
			handler({ keycode: 15, [modifier]: true });
		expect(vi.mocked(captureShortcut).mock.calls.map(([key]) => key)).toEqual([
			"Escape",
			"Enter",
			"Enter",
			"ArrowLeft",
			"Tab",
		]);
	} finally {
		setIsCursorCaptureActive(false);
	}
});

it("records held shortcuts only once until release", () => {
	vi.mocked(captureShortcut).mockClear();
	const { keydown, keyup } = createCommandListener({ C: 1, ArrowUp: 2 });
	setIsCursorCaptureActive(true);
	try {
		for (const event of [{ keycode: 1, ctrlKey: true }, { keycode: 2 }]) {
			keydown(event);
			keydown(event);
			keyup(event);
			keydown(event);
		}
		expect(vi.mocked(captureShortcut).mock.calls.map(([key]) => key)).toEqual([
			"copy",
			"copy",
			"ArrowUp",
			"ArrowUp",
		]);
	} finally {
		setIsCursorCaptureActive(false);
	}
});

it("follows active X11 layouts during capture without remapping standalone keys", () => {
	vi.mocked(captureShortcut).mockClear();
	const { keydown, keyup, applyX11Layout } = createCommandListener({
		A: 30,
		Q: 16,
		Z: 44,
		Y: 21,
		Tab: 15,
	});
	const layout = Array(96).fill("-");
	layout[15] = "a";
	layout[29] = "q";
	layout[20] = "z";
	layout[43] = "y";
	applyX11Layout(layout.join(""));
	setIsCursorCaptureActive(true);
	try {
		keydown({ keycode: 30, ctrlKey: true });
		keydown({ keycode: 16, ctrlKey: true });
		keydown({ keycode: 21, ctrlKey: true, shiftKey: true });
		keydown({ keycode: 44, ctrlKey: true });
		keydown({ keycode: 15 });
		keyup({ keycode: 16 });
		keyup({ keycode: 30 });
		layout[15] = "q";
		layout[29] = "a";
		applyX11Layout(layout.join(""));
		keydown({ keycode: 16, ctrlKey: true });
		expect(captureShortcut).toHaveBeenCalledTimes(4);
		keydown({ keycode: 30, ctrlKey: true });
		expect(vi.mocked(captureShortcut).mock.calls.map(([key]) => key)).toEqual([
			"selectAll",
			"redo",
			"redoY",
			"Tab",
			"selectAll",
		]);
	} finally {
		setIsCursorCaptureActive(false);
	}
});

it("keeps Ctrl commands and shifted commands when XKB has no Latin layout", () => {
	vi.mocked(captureShortcut).mockClear();
	const { keydown, applyX11Layout } = createCommandListener({ C: 46, Z: 44 }, true);
	applyX11Layout("-".repeat(96));
	setIsCursorCaptureActive(true);
	try {
		keydown({ keycode: 46, ctrlKey: true });
		keydown({ keycode: 44, ctrlKey: true, shiftKey: true });
		expect(vi.mocked(captureShortcut).mock.calls).toEqual([
			["copy", "Ctrl"],
			["redo", "Ctrl"],
		]);
	} finally {
		setIsCursorCaptureActive(false);
	}
});
