import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordingEditorLoading } from "../../recordingEditorLoading";
import type { SelectedSource } from "../types";

const mocks = vi.hoisted(() => ({
	reveal: vi.fn(),
	retainEditorSavePath: vi.fn(),
	setProjectPath: vi.fn(),
	showError: vi.fn(),
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	sources: vi.fn(),
	validate: vi.fn(),
	recording: false,
	selected: null as SelectedSource | null,
	exec: vi.fn(),
	geometry: vi.fn(),
	setHudRecordingPreparationActive: vi.fn(),
	showOnboardingWindow: vi.fn(),
	getHudOverlayWindow: vi.fn(),
	fromWebContents: vi.fn(),
}));
vi.mock("./iosCapture", () => ({ getIOSCaptureController: () => undefined }));
vi.mock("electron", () => ({
	shell: { showItemInFolder: mocks.reveal },
	dialog: { showErrorBox: mocks.showError },
	ipcMain: {
		handle: (name: string, handler: (...args: unknown[]) => unknown) =>
			mocks.handlers.set(name, handler),
	},
	app: {
		getName: () => "Recordly",
		focus: vi.fn(),
	},
	BrowserWindow: { getAllWindows: () => [], fromWebContents: mocks.fromWebContents },
	desktopCapturer: { getSources: mocks.sources },
}));
vi.mock("node:child_process", () => ({ execFile: mocks.exec }));
vi.mock("node:util", () => ({ promisify: () => mocks.exec }));
vi.mock("../../windows", () => ({
	cancelHiddenHudRestoreOnActivation: vi.fn(),
	getHudOverlayWindow: mocks.getHudOverlayWindow,
	setHudRecordingPreparationActive: mocks.setHudRecordingPreparationActive,
	showOnboardingWindow: mocks.showOnboardingWindow,
}));
vi.mock("../constants", () => ({ ALLOW_RECORDLY_WINDOW_CAPTURE: false }));
vi.mock("../cursor/bounds", () => ({ stopWindowBoundsCapture: vi.fn() }));
vi.mock("../recording/ffmpeg", () => ({}));
vi.mock("../windowsWindowControl", () => ({}));
vi.mock("../windowsWindowGeometry", () => ({ readWindowsWindowGeometry: mocks.geometry }));
vi.mock("../captureSelection", () => ({
	validateCaptureSource: mocks.validate,
	getSessionCaptureSource: () => mocks.selected,
}));
vi.mock("../state", () => ({
	currentVideoPath: "/recordings/old.mp4",
	currentProjectPath: "/external/old.recordly",
	retainEditorSavePath: mocks.retainEditorSavePath,
	setCurrentProjectPath: mocks.setProjectPath,
	get isCursorCaptureActive() {
		return mocks.recording;
	},
	get selectedSource() {
		return mocks.selected;
	},
	setSelectedSource: (source: SelectedSource) => {
		mocks.selected = source;
	},
}));
vi.mock("../utils", () => ({
	parseWindowId: (id: string) => Number(id.split(":")[1]) || null,
	getScreen: () => ({
		getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0 } }],
		getPrimaryDisplay: () => ({ id: 1 }),
	}),
}));

import { getDesktopSources, registerSourceHandlers } from "./sources";

const platform = process.platform;
beforeEach(() => {
	vi.clearAllMocks();
	mocks.handlers.clear();
	mocks.getHudOverlayWindow.mockReset();
	mocks.fromWebContents.mockReset();
	mocks.recording = false;
	mocks.selected = null;
	mocks.validate.mockImplementation(async (source) => source);
	mocks.exec.mockRejectedValue(new Error("wmctrl is not installed"));
	mocks.geometry.mockResolvedValue([]);
	Object.defineProperty(process, "platform", { value: "linux" });
	vi.stubEnv("XDG_SESSION_TYPE", "x11");
});
afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
	vi.unstubAllEnvs();
});
function pickerFixture(editor: BrowserWindow | null = null) {
	let current: BrowserWindow | null = null;
	const win = Object.assign(new EventEmitter(), {
		webContents: {},
		close: () => {
			current = null;
			win.emit("closed");
		},
	});
	const create = vi.fn(() => {
		current = win as unknown as BrowserWindow;
		return current;
	});
	const createEditor = vi.fn();
	const { pickSourceList } = registerSourceHandlers({
		createEditorWindow: createEditor,
		recordingEditor: { findEditor: () => editor, canReload: () => false },
		createSourceSelectorWindow: create,
		getSourceSelectorWindow: () => current,
	});
	return {
		win,
		create,
		createEditor,
		pickSourceList,
		select: (source: SelectedSource) =>
			mocks.handlers.get("select-source")!({ sender: win.webContents }, source),
	};
}
it("hands Home off to the recording HUD without hiding it from the IPC handler", () => {
	const editor = {
		hide: vi.fn(),
		show: vi.fn(),
		focus: vi.fn(),
		isDestroyed: () => false,
		isMinimized: () => false,
	};
	const hud = { show: vi.fn(), focus: vi.fn(), isDestroyed: () => false };
	pickerFixture(editor as unknown as BrowserWindow);
	mocks.fromWebContents.mockReturnValue(editor);
	mocks.getHudOverlayWindow.mockReturnValue(hud);

	const showRecordingHud = mocks.handlers.get("show-recording-hud")!;
	showRecordingHud({ sender: {} });
	expect(mocks.setHudRecordingPreparationActive).toHaveBeenLastCalledWith(true, undefined);
	showRecordingHud({ sender: {} }, { hideEditor: true });
	expect(hud.show).toHaveBeenCalledTimes(2);
	expect(hud.focus).toHaveBeenCalledTimes(2);
	expect(mocks.setHudRecordingPreparationActive).toHaveBeenLastCalledWith(true, editor);
	expect(editor.hide).not.toHaveBeenCalled();

	mocks.handlers.get("show-project-dashboard")!();
	expect(editor.show).toHaveBeenCalledOnce();
	expect(editor.focus).toHaveBeenCalledOnce();
});

it("opens only Permissions when recording needs macOS permissions", () => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	const { createEditor } = pickerFixture();
	mocks.handlers.get("show-recording-permissions")!();
	expect(mocks.showOnboardingWindow).toHaveBeenCalledExactlyOnceWith({ permissionsOnly: true });
	expect(createEditor).not.toHaveBeenCalled();
	expect(mocks.setHudRecordingPreparationActive).toHaveBeenCalledExactlyOnceWith(false);
});
it("leaves the recording controls alone during active capture", () => {
	const { createEditor } = pickerFixture();
	mocks.recording = true;
	mocks.handlers.get("show-recording-permissions")!();
	expect(createEditor).not.toHaveBeenCalled();
	expect(mocks.showOnboardingWindow).not.toHaveBeenCalled();
	expect(mocks.setHudRecordingPreparationActive).not.toHaveBeenCalled();
});
it("never enumerates or previews Wayland sources before recording", async () => {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	expect(await getDesktopSources({ types: ["screen", "window"] })).toEqual([
		{ id: "screen:linux-portal", name: "System picker", sourceType: "screen" },
	]);
	expect(await getDesktopSources({ types: ["window"] })).toEqual([]);
	expect(mocks.sources).not.toHaveBeenCalled();
});
it("completes X11 selection even without optional window raising tools", async () => {
	const picker = pickerFixture();
	const pending = picker.pickSourceList();
	const source = { id: "window:101:0", name: "Document" };
	expect(await picker.select(source)).toEqual(source);
	expect(await pending).toEqual({ success: true, source });
});
it("leaves the source list pending when a selected window no longer exists", async () => {
	const picker = pickerFixture();
	const pending = picker.pickSourceList();
	mocks.validate.mockResolvedValue(null);
	await expect(picker.select({ id: "window:101:0", name: "Document" })).rejects.toThrow(
		"no longer available",
	);
	expect(mocks.selected).toBeNull();
	picker.win.close();
	expect(await pending).toEqual({ success: false, canceled: true });
});
it("does not apply a selection after the source list is dismissed during validation", async () => {
	const picker = pickerFixture();
	const pending = picker.pickSourceList();
	let finish!: (value: SelectedSource) => void;
	mocks.validate.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	const source = { id: "screen:1:0", name: "Screen" };
	const selection = picker.select(source);
	picker.win.close();
	finish(source);
	await selection;
	expect(await pending).toEqual({ success: false, canceled: true });
	expect(mocks.selected).toBeNull();
});
it("does not change sources if recording starts during validation", async () => {
	const picker = pickerFixture();
	const pending = picker.pickSourceList();
	mocks.validate.mockImplementation(async (source) => {
		mocks.recording = true;
		return source;
	});
	await picker.select({ id: "screen:1:0", name: "Screen" });
	expect(mocks.selected).toBeNull();
	picker.win.close();
	expect(await pending).toEqual({ success: false, canceled: true });
});

for (const platform of ["darwin", "win32", "linux"]) {
	it(`starts ${platform} with no source and keeps explicit selection within the session`, async () => {
		Object.defineProperty(process, "platform", { value: platform });
		pickerFixture();
		const read = mocks.handlers.get("get-selected-source")!;
		expect(read()).toBeNull();
		const source = { id: "screen:1:0", name: "Screen 1", display_id: "1" };
		mocks.selected = source;
		expect(read()).toEqual(source);
	});
}

it("Wayland starts unselected and prepares its portal only after an explicit picker request", async () => {
	vi.stubEnv("XDG_SESSION_TYPE", "wayland");
	const picker = pickerFixture();
	expect(mocks.handlers.get("get-selected-source")!()).toBeNull();
	await mocks.handlers.get("open-source-selector")!();
	expect(mocks.handlers.get("get-selected-source")!()).toEqual({
		id: "screen:linux-portal",
		name: "System picker",
		sourceType: "screen",
	});
	expect(picker.create).not.toHaveBeenCalled();
	expect(mocks.sources).not.toHaveBeenCalled();
});

function hudIconFixture() {
	pickerFixture();
	mocks.selected = { id: "window:101:0", name: "Selected window" };
	const mainFrame = {};
	const sender = { mainFrame };
	mocks.getHudOverlayWindow.mockReturnValue({ webContents: sender });
	const request = mocks.handlers.get("get-selected-window-icon")!;
	const readIcon = () => request({ sender, senderFrame: mainFrame }, "window:101:0");
	return { request, readIcon, sender };
}

it("returns only the selected window icon to the HUD main frame", async () => {
	const { request, readIcon, sender } = hudIconFixture();
	await expect(request({ sender, senderFrame: {} }, "window:101:0")).resolves.toBeNull();
	await expect(
		request({ sender, senderFrame: sender.mainFrame }, "window:102:0"),
	).resolves.toBeNull();
	expect(mocks.sources).not.toHaveBeenCalled();

	const resize = vi.fn(() => ({ toDataURL: () => "data:image/png;base64,icon" }));
	mocks.sources.mockResolvedValueOnce([
		{ id: "window:102:0" },
		{ id: "window:101:0", appIcon: { isEmpty: () => false, resize } },
	]);
	await expect(readIcon()).resolves.toBe("data:image/png;base64,icon");
	expect(resize).toHaveBeenCalledWith({ width: 40 });
});

it("keeps selection usable when icon enumeration fails or the source changes mid-lookup", async () => {
	const { readIcon } = hudIconFixture();
	const selected = mocks.selected;
	mocks.sources.mockRejectedValueOnce(new Error("Icon lookup failed"));
	await expect(readIcon()).resolves.toBeNull();
	expect(mocks.handlers.get("get-selected-source")!()).toBe(selected);

	const resize = vi.fn();
	mocks.sources.mockImplementationOnce(async () => {
		mocks.selected = { id: "screen:1:0", name: "Screen" };
		return [{ id: "window:101:0", appIcon: { isEmpty: () => false, resize } }];
	});
	await expect(readIcon()).resolves.toBeNull();
	expect(resize).not.toHaveBeenCalled();
});

it("hides the full-screen NVIDIA overlay window from Windows window sources", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	mocks.sources.mockResolvedValue([
		{ id: "window:201:0", name: "NVIDIA GeForce Overlay", display_id: "" },
		{ id: "window:202:0", name: "NVIDIA GeForce Overlay DT", display_id: "" },
		{ id: "window:203:0", name: "NVIDIA Overlay", display_id: "" },
		{ id: "window:204:0", name: "NVIDIA overlay settings — Notes", display_id: "" },
	]);
	const sources = await getDesktopSources({ types: ["window"] }, { strict: true });
	expect(sources.map((source) => source.id)).toEqual(["window:204:0"]);
});
it("hides click-through overlay windows from Windows window sources", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	mocks.geometry.mockResolvedValue([301]);
	mocks.sources.mockResolvedValue([
		{ id: "window:301:0", name: "AMD overlay", display_id: "" },
		{ id: "window:302:0", name: "Document", display_id: "" },
	]);
	const sources = await getDesktopSources({ types: ["window"] }, { strict: true });
	expect(sources.map((source) => source.id)).toEqual(["window:302:0"]);
	expect(mocks.geometry).toHaveBeenCalledWith(["--list-click-through-windows"]);
});
it("keeps every Windows window source when the click-through probe fails", async () => {
	Object.defineProperty(process, "platform", { value: "win32" });
	mocks.geometry.mockRejectedValue(new Error("helper blocked"));
	mocks.sources.mockResolvedValue([
		{ id: "window:301:0", name: "AMD overlay", display_id: "" },
		{ id: "window:302:0", name: "Document", display_id: "" },
	]);
	const sources = await getDesktopSources({ types: ["window"] }, { strict: true });
	expect(sources.map((source) => source.id)).toEqual(["window:301:0", "window:302:0"]);
});
it("does not probe Win32 window styles on other platforms", async () => {
	mocks.sources.mockResolvedValue([]);
	await getDesktopSources({ types: ["window"] }, { strict: true });
	expect(mocks.geometry).not.toHaveBeenCalled();
});

it.each([
	undefined,
	"Capture failed",
])("waits for finalization before handling a recording with a busy editor (error: %s)", async (error) => {
	const editor = {
		webContents: { mainFrame: {} },
		isMinimized: () => false,
		reload: vi.fn(),
		show: vi.fn(),
		focus: vi.fn(),
	} as unknown as BrowserWindow;
	pickerFixture(editor);
	const sender = Object.assign(new EventEmitter(), { id: 42, isDestroyed: () => false });
	const open = mocks.handlers.get("open-loading-recording-editor")!;
	expect(open({ sender })).toEqual({ success: true });
	expect(editor.reload).not.toHaveBeenCalled();
	expect(mocks.setProjectPath).not.toHaveBeenCalled();
	expect(mocks.retainEditorSavePath).toHaveBeenCalledWith(
		editor.webContents.mainFrame,
		"/external/old.recordly",
	);
	expect(mocks.reveal).not.toHaveBeenCalled();
	expect(mocks.showError).not.toHaveBeenCalled();
	expect(recordingEditorLoading.stageBlockedRecording(sender.id, "/recordings/new.mp4")).toBe(
		true,
	);
	expect(recordingEditorLoading.stageBlockedRecording(43, "/recordings/old.mp4")).toBe(false);
	await mocks.handlers.get("finish-recording-editor")!({ sender }, error);
	if (error) {
		expect(mocks.showError).toHaveBeenCalledWith("Recordly", error);
		expect(mocks.reveal).not.toHaveBeenCalled();
	} else {
		expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith("/recordings/new.mp4");
	}
});
