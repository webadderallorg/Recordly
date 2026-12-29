import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import {
	getHudCaptureExcludedProcessIds,
	shouldProtectHudCapture,
	supportsHudCaptureProtection,
} from "../src/lib/hudCaptureProtection";
import {
	getHudOverlayWindowBounds,
	getX11HudRecordingShape,
	type HudOverlayRegion,
	shouldExpandHudOverlayFallback,
	X11_HUD_FULL_SHAPE,
} from "./hudOverlayBounds";
import { supportsX11HudWindowDrag } from "./hudOverlayWindowOptions";

describe("HUD capture protection lifecycle", () => {
	it("uses window protection on Windows and macOS only", () => {
		expect(supportsHudCaptureProtection("win32")).toBe(true);
		expect(supportsHudCaptureProtection("darwin")).toBe(true);
		expect(supportsHudCaptureProtection("linux")).toBe(false);
	});

	it("only builds a macOS process exclusion when protection is enabled", () => {
		expect(getHudCaptureExcludedProcessIds("darwin", true, 734)).toEqual([734]);
		expect(getHudCaptureExcludedProcessIds("darwin", false, 734)).toEqual([]);
		expect(getHudCaptureExcludedProcessIds("win32", true, 734)).toEqual([]);
		expect(getHudCaptureExcludedProcessIds("linux", true, 734)).toEqual([]);
	});
});

it("protects initial capture frames while keeping idle and failed starts visible", () => {
	expect(shouldProtectHudCapture(true, false, false)).toBe(false);
	expect(shouldProtectHudCapture(true, false, true)).toBe(true);
	expect(shouldProtectHudCapture(true, true, false)).toBe(true);
	expect(shouldProtectHudCapture(true, false, false)).toBe(false);
	expect(shouldProtectHudCapture(false, true, true)).toBe(false);
});

it("restores the latest requested HUD mouse state when source selection ends", () => {
	// Run the actual main-process setters and IPC listeners without opening native windows.
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const setters = source.slice(
		source.indexOf("function setHudOverlayMousePassthrough("),
		source.indexOf("// Keep compatibility with existing drag IPC/state."),
	);
	const listeners = new Map<string, (_event: unknown, value: boolean) => void>();
	const mouse = vi.fn();
	const context = {
		hudOverlayIgnoringMouse: true,
		hudOverlaySourceSelectionActive: false,
		hudOverlayRecordingActive: false,
		hudOverlayMouseReassertTimer: null,
		hudOverlayWindow: { isDestroyed: () => false, setIgnoreMouseEvents: mouse },
		isHudOverlayMousePassthroughSupported: () => true,
		applyHudOverlayBounds: vi.fn(),
		setHudOverlayFallbackExpanded: vi.fn(),
		ipcMain: {
			on: (channel: string, listener: (_event: unknown, value: boolean) => void) =>
				listeners.set(channel, listener),
		},
	};
	runInNewContext(ts.transpileModule(setters, {}).outputText, context);
	const request = (ignore: boolean) =>
		listeners.get("hud-overlay-set-ignore-mouse")!(null, ignore);
	const select = (active: boolean) =>
		listeners.get("hud-overlay-set-source-selection-active")!(null, active);
	request(false);
	expect(mouse).toHaveBeenLastCalledWith(false);
	select(true);
	expect(mouse).toHaveBeenLastCalledWith(true, { forward: true });
	select(false);
	expect(mouse).toHaveBeenLastCalledWith(false);
	// Pointer changes during selection supersede the earlier state without disabling passthrough.
	select(true);
	request(true);
	select(false);
	expect(mouse).toHaveBeenLastCalledWith(true, { forward: true });
	select(true);
	request(false);
	expect(mouse).toHaveBeenLastCalledWith(true, { forward: true });
	select(false);
	expect(mouse).toHaveBeenLastCalledWith(false);
	// Repeated/cancelled selection notifications do not replace the saved request.
	select(true);
	select(true);
	select(false);
	expect(mouse).toHaveBeenLastCalledWith(false);
});

it("keeps the hovered HUD interactive across the work area when recording starts", () => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const bounds = source.slice(
		source.indexOf("function getHudOverlayBounds("),
		source.indexOf("function getUpdateToastBounds("),
	);
	const passthrough = source.slice(
		source.indexOf("function setHudOverlayMousePassthrough("),
		source.indexOf('ipcMain.on("hud-overlay-set-ignore-mouse"'),
	);
	const recordingActive = source.slice(
		source.indexOf("export function setHudOverlayRecordingActive("),
		source.indexOf("export function createUpdateToastWindow("),
	);
	const mouse = vi.fn();
	const setBounds = vi.fn();
	const workArea = { x: 1920, y: 24, width: 1536, height: 816 };
	const context: Record<string, unknown> = {
		hudOverlayIgnoringMouse: true,
		hudOverlaySourceSelectionActive: false,
		hudOverlayRecordingActive: false,
		hudOverlayFallbackExpanded: false,
		hudOverlayWebcamPreviewVisible: false,
		hudCaptureStarting: true,
		hudOverlayMouseReassertTimer: null,
		hudOverlayWindow: {
			isDestroyed: () => false,
			isVisible: () => false,
			setBounds,
			setIgnoreMouseEvents: mouse,
		},
		isHudOverlayMousePassthroughSupported: () => true,
		getHudOverlayDisplay: () => ({ workArea }),
		getHudOverlayWindowBounds,
		x11HudDraggedBounds: undefined,
		x11HudRecordingShapeKey: "",
		isHudOverlayResizable: () => false,
		positionUpdateToastWindow: vi.fn(),
		shouldExpandHudOverlayFallback,
		setHudOverlayFallbackExpanded: vi.fn(),
		notifyEditorMode: vi.fn(),
		reassertHudOverlayCaptureProtection: vi.fn(),
	};
	runInNewContext(
		`${ts.transpileModule(`${bounds}\n${passthrough}\n${recordingActive.replace("export ", "")}`, {}).outputText}
		this.setHudOverlayMousePassthrough = setHudOverlayMousePassthrough;
		this.setHudOverlayRecordingActive = setHudOverlayRecordingActive;`,
		context,
	);
	const setPassthrough = context.setHudOverlayMousePassthrough as (ignore: boolean) => void;
	const setRecording = context.setHudOverlayRecordingActive as (recording: boolean) => void;

	// The pointer rests on the record button, so the renderer has made the HUD interactive.
	setPassthrough(false);
	setRecording(true);
	expect(setBounds).toHaveBeenLastCalledWith(workArea, false);
	expect(mouse).toHaveBeenLastCalledWith(false);

	// A pointer away from the HUD still leaves the recorded app clickable.
	setPassthrough(true);
	setRecording(false);
	expect(mouse).toHaveBeenLastCalledWith(true, { forward: true });
});

it("preserves user/compositor HUD size on Wayland across recording state changes", () => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const bounds = source.slice(
		source.indexOf("function getHudOverlayBounds("),
		source.indexOf("function getUpdateToastBounds("),
	);
	const setBounds = vi.fn();
	const setSize = vi.fn();
	let currentBounds = { x: 100, y: 200, width: 920, height: 480 };
	const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
	const context: Record<string, unknown> = {
		hudOverlayFallbackExpanded: false,
		hudOverlayRecordingActive: false,
		hudOverlayWebcamPreviewVisible: true,
		hudOverlayWindow: {
			isDestroyed: () => false,
			isVisible: () => false,
			getBounds: () => currentBounds,
			setBounds,
			setSize,
		},
		isHudOverlayMousePassthroughSupported: () => false,
		isHudOverlayResizable: () => true,
		getHudOverlayDisplay: () => ({ workArea }),
		getHudOverlayWindowBounds,
		x11HudDraggedBounds: undefined,
		positionUpdateToastWindow: vi.fn(),
		shouldExpandHudOverlayFallback,
	};
	runInNewContext(
		`${ts.transpileModule(bounds, {}).outputText}
		this.applyHudOverlayBounds = applyHudOverlayBounds;`,
		context,
	);
	const applyBounds = context.applyHudOverlayBounds as () => void;

	context.hudOverlayRecordingActive = true;
	applyBounds();
	expect(setBounds).not.toHaveBeenCalled();
	expect(setSize).not.toHaveBeenCalled();

	// Only clamps if a display shrinks smaller than the current Wayland window.
	currentBounds = { x: 100, y: 200, width: 2200, height: 1200 };
	applyBounds();
	expect(setSize).toHaveBeenCalledWith(1920, 1080, false);
});

it.each([
	{ session: "X11", env: { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" }, resize: [true, false] },
	{
		session: "Wayland with XWayland",
		env: { DISPLAY: ":0", XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
		resize: [],
	},
	{ session: "no display", env: {}, resize: [] },
])("resizes only for an open HUD menu on $session", ({ env, resize }) => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const setters = source.slice(
		source.indexOf("function setHudOverlayMousePassthrough("),
		source.indexOf("// Keep compatibility with existing drag IPC/state."),
	);
	const sender = {};
	type Handler = (event: { sender: object }, value: boolean) => void;
	const handlers = new Map<string, Handler>();
	const changes: boolean[] = [];
	const context = {
		process: { platform: "linux", env },
		app: { commandLine: { getSwitchValue: () => "" } },
		supportsX11HudWindowDrag,
		hudOverlayIgnoringMouse: true,
		hudOverlaySourceSelectionActive: false,
		hudOverlayRecordingActive: false,
		hudOverlayFallbackExpanded: false,
		hudOverlayMouseReassertTimer: null,
		hudOverlayWindow: {
			webContents: sender,
			isDestroyed: () => false,
			setIgnoreMouseEvents: vi.fn(),
		},
		isHudOverlayMousePassthroughSupported: () => false,
		setHudOverlayFallbackExpanded(expanded: boolean) {
			context.hudOverlayFallbackExpanded = expanded;
			changes.push(expanded);
		},
		ipcMain: { on: (channel: string, handler: Handler) => handlers.set(channel, handler) },
	};
	runInNewContext(ts.transpileModule(setters, {}).outputText, context);
	handlers.get("hud-overlay-set-ignore-mouse")!({ sender }, false);
	expect(changes).toEqual([]);

	const menu = handlers.get("hud-overlay-set-popover-open")!;
	menu({ sender: {} }, true);
	context.hudOverlayRecordingActive = true;
	menu({ sender }, true);
	context.hudOverlayRecordingActive = false;
	context.hudOverlaySourceSelectionActive = true;
	menu({ sender }, true);
	context.hudOverlaySourceSelectionActive = false;
	expect(changes).toEqual([]);

	menu({ sender }, true);
	menu({ sender }, true);
	handlers.get("hud-overlay-set-ignore-mouse")!({ sender }, true);
	menu({ sender }, false);
	expect(changes).toEqual(resize);
});

it("restores the whole X11 HUD when a recording ends instead of leaving an empty shape", () => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const setter = source.slice(
		source.indexOf("function applyX11HudRecordingShape("),
		source.indexOf('ipcMain.on("hud-overlay-set-popover-open"'),
	);
	const win = {
		getContentBounds: () => ({ x: 0, y: 0, width: 860, height: 160 }),
		setShape: vi.fn(),
	};
	const context = {
		getX11HudRecordingShape,
		X11_HUD_FULL_SHAPE,
		hudOverlayRecordingActive: true,
		x11HudRecordingShapeKey: "",
	} as {
		hudOverlayRecordingActive: boolean;
		applyX11HudRecordingShape: (window: typeof win, regions?: HudOverlayRegion[]) => void;
	};
	runInNewContext(ts.transpileModule(setter, {}).outputText, context);

	context.applyX11HudRecordingShape(win, [{ left: 312, top: 74, right: 548, bottom: 128 }]);
	expect(win.setShape).toHaveBeenLastCalledWith([{ x: 304, y: 66, width: 252, height: 70 }]);

	context.hudOverlayRecordingActive = false;
	context.applyX11HudRecordingShape(win);
	expect(win.setShape).toHaveBeenLastCalledWith([X11_HUD_FULL_SHAPE]);
});

it("serializes teleprompter exclusions with preferences during native countdown", async () => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const handler = source.slice(
		source.indexOf("let windowsTeleprompterRequest"),
		source.indexOf("// The macOS HUD uses a non-activating panel"),
	);
	const queue = source.slice(
		source.indexOf("let hudCaptureProtectionUpdates"),
		source.indexOf("const editorWindows ="),
	);
	const hud = { webContents: {} };
	const send = vi.fn().mockResolvedValue(undefined);
	const persist = vi.fn();
	const handlers = new Map<string, (event: unknown, value: boolean) => unknown>();
	const register = (channel: string, fn: (event: unknown, value: boolean) => unknown) =>
		handlers.set(channel, fn);
	const context = {
		process: { platform: "darwin", pid: 734 },
		nativeCaptureProcess: {},
		ipcMain: { on: register, handle: register },
		getHudOverlayWindow: () => hud,
		hudOverlayTeleprompterActive: false,
		hudOverlayHiddenFromCapture: false,
		loadHudOverlayCaptureProtectionSetting: () => context.hudOverlayHiddenFromCapture,
		persistHudOverlayCaptureProtectionSetting: persist,
		getHudCaptureExcludedProcessIds,
		sendNativeHudCaptureExclusions: send,
		reassertHudOverlayCaptureProtection: vi.fn(),
	};
	runInNewContext(
		ts.transpileModule(handler + queue, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
			.outputText,
		context,
	);
	const toggle = handlers.get("hud-overlay-set-teleprompter-active")!;
	const save = handlers.get("set-hud-overlay-capture-protection")!;
	const event = { sender: hud.webContents };
	let release!: () => void;
	send.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				release = resolve;
			}),
	);
	const visible = vi.fn();
	const pending = Promise.resolve(toggle(event, true)).then(visible);
	await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
	expect(visible).not.toHaveBeenCalled();
	release();
	await pending;
	expect(visible).toHaveBeenCalledWith(true);
	await save(event, false);
	expect(send.mock.calls.map((call) => call[1])).toEqual([[734], [734]]);
	toggle(event, false);
	await save(event, true);
	expect(send.mock.calls.map((call) => call[1])).toEqual([[734], [734], [], [734]]);
	expect(persist.mock.calls).toEqual([[false], [true]]);
	send.mockRejectedValueOnce(new Error("filter rejected"));
	await expect(toggle(event, true)).resolves.toBe(false);
	await expect(toggle({ sender: {} }, true)).resolves.toBe(false);

	// A failed release leaves the helper excluding this process even though
	// the HUD has already requested that the script be hidden.
	await expect(toggle(event, true)).resolves.toBe(true);
	await save(event, false);
	expect(send).toHaveBeenLastCalledWith(context.nativeCaptureProcess, [734]);
	send.mockClear();
	send.mockRejectedValueOnce(new Error("release rejected"));
	await expect(toggle(event, false)).resolves.toBe(false);
	await expect(toggle(event, false)).resolves.toBe(true);
	expect(send.mock.calls.map((call) => call[1])).toEqual([[], []]);
});

it("requires confirmed Windows capture protection before acknowledging a script", async () => {
	const source = readFileSync(new URL("./windows.ts", import.meta.url), "utf8");
	const apply = source.slice(
		source.indexOf("function applyHudOverlayCaptureProtectionToWindow("),
		source.indexOf("export function beginHudCaptureProtection()"),
	);
	const reassert = source
		.slice(
			source.indexOf("export function reassertHudOverlayCaptureProtection("),
			source.indexOf("function persistHudOverlayCaptureProtectionSetting("),
		)
		.replace("export ", "");
	const handler = source.slice(
		source.indexOf("let windowsTeleprompterRequest"),
		source.indexOf("// The macOS HUD uses a non-activating panel"),
	);
	const hud = {
		webContents: {},
		setContentProtection: vi.fn(),
		isContentProtected: vi.fn().mockReturnValue(true),
	};
	const confirm = vi.fn().mockResolvedValue(false);
	let toggle!: (event: unknown, active: boolean) => Promise<boolean>;
	const context = {
		process: { platform: "win32" },
		confirmWindowsDisplayAffinity: confirm,
		console: { warn: vi.fn() },
		ipcMain: {
			handle: (_channel: string, fn: typeof toggle) => {
				toggle = fn;
			},
		},
		getHudOverlayWindow: () => hud,
		preference: false,
		getHudOverlayCaptureProtectionEnabled: (): boolean =>
			context.preference || context.hudOverlayTeleprompterActive,
		hudOverlayTeleprompterActive: false,
		hudOverlayRecordingActive: false,
		hudCaptureStarting: false,
		supportsHudCaptureProtection,
		shouldProtectHudCapture,
	};
	runInNewContext(
		ts.transpileModule(apply + reassert + handler, {
			compilerOptions: { target: ts.ScriptTarget.ES2022 },
		}).outputText,
		context,
	);
	const event = { sender: hud.webContents };
	await expect(toggle(event, false)).resolves.toBe(true);
	await expect(toggle({ sender: {} }, true)).resolves.toBe(false);
	expect(confirm).not.toHaveBeenCalled();
	hud.setContentProtection.mockImplementationOnce(() => {
		throw new Error("denied");
	});
	await expect(toggle(event, true)).resolves.toBe(false);
	expect(context.hudOverlayTeleprompterActive).toBe(false);
	await expect(toggle(event, true)).resolves.toBe(false);
	expect(context.hudOverlayTeleprompterActive).toBe(false);
	expect(confirm).toHaveBeenCalledExactlyOnceWith(hud, true);
	const pending = Promise.withResolvers<boolean>();
	confirm.mockReturnValueOnce(pending.promise);
	const visible = vi.fn();
	const activation = toggle(event, true).then(visible);
	await Promise.resolve();
	expect(visible).not.toHaveBeenCalled();
	pending.resolve(true);
	await activation;
	expect(visible).toHaveBeenCalledWith(true);
	expect(hud.setContentProtection).toHaveBeenLastCalledWith(true);
	// The requested state is now off, but Windows still reports protection.
	await expect(toggle(event, false)).resolves.toBe(false);
	expect(hud.setContentProtection).toHaveBeenLastCalledWith(false);
	hud.setContentProtection.mockImplementationOnce(() => {
		throw new Error("denied");
	});
	await expect(toggle(event, false)).resolves.toBe(false);
	hud.setContentProtection.mockClear();
	confirm.mockResolvedValue(true);
	await expect(toggle(event, false)).resolves.toBe(true);
	expect(hud.setContentProtection).toHaveBeenLastCalledWith(false);

	// A saved preference still protects a recording after the script closes.
	context.preference = true;
	context.hudOverlayRecordingActive = true;
	expect(confirm).toHaveBeenLastCalledWith(hud, false);
	await expect(toggle(event, true)).resolves.toBe(true);
	hud.setContentProtection.mockClear();
	await expect(toggle(event, false)).resolves.toBe(true);
	expect(context.hudOverlayTeleprompterActive).toBe(false);
	expect(hud.setContentProtection).toHaveBeenLastCalledWith(true);
	expect(confirm).toHaveBeenLastCalledWith(hud, true);

	// A stale failure cannot clear a newer successful activation, even across a release.
	context.preference = false;
	const stale = Promise.withResolvers<boolean>();
	confirm.mockReturnValueOnce(stale.promise);
	const earlier = toggle(event, true);
	await expect(toggle(event, false)).resolves.toBe(true);
	await expect(toggle(event, true)).resolves.toBe(true);
	stale.resolve(false);
	await expect(earlier).resolves.toBe(false);
	expect(context.hudOverlayTeleprompterActive).toBe(true);
	expect(hud.setContentProtection).toHaveBeenLastCalledWith(true);

	const late = Promise.withResolvers<boolean>();
	confirm.mockReturnValueOnce(late.promise);
	const release = toggle(event, false);
	context.preference = true;
	late.resolve(true);
	await expect(release).resolves.toBe(false);
});
