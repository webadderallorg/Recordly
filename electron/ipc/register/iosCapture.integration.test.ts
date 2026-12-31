import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	CommittedIOSRecording,
	IOSCaptureEvent,
	IOSCaptureSnapshot,
} from "../../../src/shared/iosCapture";
import type { IOSHelperRequest } from "../recording/ios/helperProcess";
import type { IOSPreviewFrame } from "../recording/ios/preview";

interface TestWindow {
	webContents: EventEmitter & {
		mainFrame: { url: string };
		send: ReturnType<typeof vi.fn>;
		isDestroyed: () => boolean;
	};
	isDestroyed: () => boolean;
	close: ReturnType<typeof vi.fn>;
}
interface TestHelper {
	preview?: (frame: IOSPreviewFrame) => void;
	requests: IOSHelperRequest[];
	shutdown: ReturnType<typeof vi.fn>;
}
const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (event: IpcMainInvokeEvent, value?: unknown) => unknown>(),
	windows: [] as TestWindow[],
	helpers: [] as TestHelper[],
	enabled: false,
	root: "",
	hud: undefined as TestWindow | undefined,
	selectedSource: undefined as unknown,
	session: { videoPath: "/existing.mov" },
	scan: vi.fn(),
	recover: vi.fn(),
	resolveDirectory: vi.fn(),
	discard: vi.fn(),
	approveRead: vi.fn(),
	reveal: vi.fn(),
	showMessageBox: vi.fn(),
	ensureBinary: vi.fn(),
	device: {
		sourceType: "ios-device",
		id: "ios-device:phone",
		deviceToken: "phone",
		displayName: "Phone",
		generation: 1,
		deviceAudio: "unknown",
	} as const,
	format: {
		codedWidth: 640,
		codedHeight: 480,
		displayWidth: 640,
		displayHeight: 480,
		codec: "avc1",
		colorPrimaries: "ITU_R_709_2",
		transferFunction: "ITU_R_709_2",
		ycbcrMatrix: "ITU_R_709_2",
		fullRange: false,
		transform: [1, 0, 0, 1, 0, 0],
		observedFrameRate: 30,
		fingerprint: "test",
	} as const,
}));
vi.mock("electron", () => ({
	app: { getAppPath: () => "/recordly", isPackaged: false, getVersion: () => "test" },
	BrowserWindow: {
		fromWebContents: (sender: unknown) =>
			mocks.windows.find((win) => win.webContents === sender),
		getAllWindows: () => mocks.windows,
	},
	ipcMain: {
		handle: (
			channel: string,
			handler: (event: IpcMainInvokeEvent, value?: unknown) => unknown,
		) => mocks.handlers.set(channel, handler),
		on: vi.fn(),
	},
	dialog: { showMessageBox: mocks.showMessageBox, showSaveDialog: vi.fn() },
	powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
	systemPreferences: { getMediaAccessStatus: () => "granted", askForMediaAccess: vi.fn() },
	shell: { openPath: vi.fn(), showItemInFolder: mocks.reveal },
	desktopCapturer: {},
}));
vi.mock("../../rendererServer", () => ({ getPackagedRendererBaseUrl: () => undefined }));
vi.mock("../../windows", () => ({
	getHudOverlayWindow: () => mocks.hud,
	setHudRecordingPreparationActive: vi.fn(),
	cancelHiddenHudRestoreOnActivation: vi.fn(),
	reassertHudOverlayMousePassthrough: vi.fn(),
}));
vi.mock("../paths/binaries", () => ({ ensureIOSDeviceCaptureHelperBinary: mocks.ensureBinary }));
vi.mock("../project/manager", () => ({ rememberApprovedLocalReadPath: mocks.approveRead }));
vi.mock("../recording/ios/featurePolicy", () => ({ isIOSCaptureEnabled: () => mocks.enabled }));
vi.mock("../recording/ios/finalize", () => ({
	finalizeIOSRecording: vi.fn(async ({ storage, nativeResult }) =>
		recording(storage.sessionId, nativeResult.stopReason),
	),
}));
vi.mock("../recording/ios/recovery", () => ({
	IOSRecoveryRegistry: class {
		scan = mocks.scan;
		recover = mocks.recover;
		resolveDirectory = mocks.resolveDirectory;
		discard = mocks.discard;
	},
}));
vi.mock("../recording/ios/storage", async (importOriginal) => {
	const original = await importOriginal<typeof import("../recording/ios/storage")>();
	return {
		...original,
		allocateIOSSessionStorage: async (root: string, sessionId: string) => ({
			sessionId,
			directory: path.join(root, `ios-${sessionId}`),
			journalPath: path.join(root, `ios-${sessionId}`, "capture-journal.json"),
		}),
		updateIOSJournal: vi.fn(async () => undefined),
		validateIOSStorage: vi.fn(async () => undefined),
	};
});
vi.mock("../state", () => ({
	isCursorCaptureActive: false,
	get selectedSource() {
		return mocks.selectedSource;
	},
	setSelectedSource: (source: unknown) => {
		mocks.selectedSource = source;
	},
	currentProjectPath: "/existing.recordly",
	get currentVideoPath() {
		return mocks.session.videoPath;
	},
	get currentRecordingSession() {
		return mocks.session;
	},
	setCurrentProjectPath: vi.fn(),
	setCurrentRecordingSession: vi.fn((session: { videoPath: string }) => {
		mocks.session = session;
	}),
	setCurrentVideoPath: vi.fn(),
}));
vi.mock("../utils", () => ({
	getRecordingsDir: async () => mocks.root,
	getScreen: vi.fn(),
	parseWindowId: () => null,
}));
vi.mock("../constants", () => ({ ALLOW_RECORDLY_WINDOW_CAPTURE: false }));
vi.mock("../cursor/bounds", () => ({
	getNativeMacWindowSources: vi.fn(),
	resolveLinuxWindowBounds: vi.fn(),
	resolveMacWindowBounds: vi.fn(),
	stopWindowBoundsCapture: vi.fn(),
}));
vi.mock("../recording/ffmpeg", () => ({
	getDisplayBoundsForSource: vi.fn(),
	getDisplayWorkAreaForSource: vi.fn(),
}));
vi.mock("../windowsWindowControl", () => ({
	bringWindowsWindowForward: vi.fn(),
	resolveWindowsWindowBounds: vi.fn(),
}));
vi.mock("../recording/ios/helperProcess", () => ({
	IOSHelperProcess: class {
		requests: IOSHelperRequest[] = [];
		private listeners = new Set<(event: IOSCaptureEvent) => void>();
		private sequence = 0;
		private sessionId?: string;
		private generation = 0;
		shutdown = vi.fn(async () => undefined);
		constructor() {
			mocks.helpers.push(this);
		}
		private emit(event: string, payload: unknown, scoped = true) {
			const message = {
				protocolVersion: 1,
				sequence: ++this.sequence,
				event,
				payload,
				...(scoped ? { sessionId: this.sessionId, generation: this.generation } : {}),
			} as IOSCaptureEvent;
			for (const listener of this.listeners) listener(message);
		}
		async request(input: IOSHelperRequest) {
			this.requests.push(input);
			if (input.command === "discover")
				queueMicrotask(() =>
					this.emit(
						"inventoryChanged",
						{ devices: [mocks.device], microphones: [], inventoryGeneration: 1 },
						false,
					),
				);
			if (input.command === "prepare") {
				this.sessionId = input.sessionId;
				this.generation = input.generation!;
				queueMicrotask(() =>
					this.emit("prepared", {
						source: mocks.device,
						options: input.payload!.options,
						format: mocks.format,
						mode: "passthrough",
					}),
				);
			}
			if (input.command === "start")
				queueMicrotask(() =>
					this.emit("recordingStarted", {
						firstHostTime: { value: "1", timescale: 1 },
						acceptedVideoSamples: 1,
					}),
				);
			if (input.command === "stop")
				queueMicrotask(() =>
					this.emit("nativeFinalized", {
						result: {
							sessionId: this.sessionId,
							stopReason: "stopped",
							mode: "passthrough",
							format: mocks.format,
							timingFile: "native-timing.json",
							video: {
								relativeName: "source-video.mov",
								mediaKind: "video",
								firstHostTime: { value: "1", timescale: 1 },
								duration: { value: "1", timescale: 1 },
								sampleCount: 1,
								videoFormat: mocks.format,
							},
						},
					}),
				);
			return {
				protocolVersion: 1,
				event: "accepted",
				sequence: ++this.sequence,
				requestId: "test",
				payload: {},
			};
		}
		onEvent(listener: (event: IOSCaptureEvent) => void) {
			this.listeners.add(listener);
			return () => {
				this.listeners.delete(listener);
			};
		}
		onExit() {
			return () => undefined;
		}
		preview?: (frame: IOSPreviewFrame) => void;
		onPreview(listener: (frame: IOSPreviewFrame) => void) {
			this.preview = listener;
			return () => {
				this.preview = undefined;
			};
		}
	},
}));

function recording(sessionId: string, stopReason = "stopped"): CommittedIOSRecording {
	return {
		sessionId,
		videoPath: path.join(mocks.root, `ios-${sessionId}`, "source-video.mov"),
		hideOverlayCursorByDefault: true,
		captureMetadata: {
			version: 1,
			sourceKind: "ios-device",
			mode: "passthrough",
			format: mocks.format,
			deviceAudioRecorded: false,
			narrationRecorded: false,
			stopReason,
			interrupted: stopReason !== "stopped",
		},
	};
}
function createWindow() {
	const webContents = Object.assign(new EventEmitter(), {
		mainFrame: {
			url: `${pathToFileURL("/recordly/dist/index.html").href}?windowType=hud-overlay`,
		},
		send: vi.fn(),
		isDestroyed: () => false,
	});
	const win = {
		webContents,
		isDestroyed: () => false,
		close: vi.fn(),
		isMinimized: () => false,
		show: vi.fn(),
		hide: vi.fn(),
		focus: vi.fn(),
		reload: vi.fn(),
	};
	mocks.windows.push(win);
	return win;
}
function event(win: TestWindow, patch: Partial<IpcMainInvokeEvent> = {}): IpcMainInvokeEvent {
	return {
		sender: win.webContents,
		senderFrame: win.webContents.mainFrame,
		...patch,
	} as unknown as IpcMainInvokeEvent;
}
async function invoke(channel: string, sender: IpcMainInvokeEvent, value?: unknown) {
	const handler = mocks.handlers.get(channel);
	if (!handler) throw new Error(`Handler missing: ${channel}`);
	return handler(sender, value);
}
let closeController: (() => Promise<void>) | undefined;
beforeEach(async () => {
	vi.resetModules();
	vi.clearAllMocks();
	vi.unstubAllEnvs();
	mocks.handlers.clear();
	mocks.windows.length = 0;
	mocks.helpers.length = 0;
	mocks.hud = undefined;
	mocks.selectedSource = undefined;
	mocks.session = { videoPath: "/existing.mov" };
	mocks.enabled = false;
	mocks.root = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-ios-ipc-test-"));
	mocks.ensureBinary.mockResolvedValue("/recordly/helper");
	mocks.approveRead.mockResolvedValue(undefined);
	mocks.scan.mockResolvedValue([]);
	mocks.resolveDirectory.mockResolvedValue(mocks.root);
	mocks.showMessageBox.mockResolvedValue({ response: 1 });
});
afterEach(async () => {
	await closeController?.();
	closeController = undefined;
	await fs.rm(mocks.root, { recursive: true, force: true });
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});
async function register(enabled = true, existingEditor = false) {
	mocks.enabled = enabled;
	const main = createWindow();
	const picker = createWindow();
	const editor = createWindow();
	mocks.hud = main;
	const createEditor = vi.fn();
	const recordingChanged = vi.fn();
	const canReload = vi.fn(() => true);
	const sources = await import("./sources");
	const { openSavedRecording } = sources.registerSourceHandlers({
		recordingEditor: {
			findEditor: () => (existingEditor ? (editor as never) : null),
			canReload,
		},
		createEditorWindow: createEditor,
		createSourceSelectorWindow: () => picker as never,
		getSourceSelectorWindow: () => picker as never,
	});
	const module = await import("./iosCapture");
	const controller = module.registerIOSCaptureHandlers({
		getMainWindow: () => main as never,
		getSourceSelectorWindow: () => picker as never,
		openSavedRecording,
		onRecordingStateChange: recordingChanged,
	});
	closeController = () => controller.shutdown();
	return { main, picker, editor, controller, createEditor, recordingChanged, canReload };
}
async function prepare(main: TestWindow) {
	await invoke("ios-capture:discover", event(main));
	return (await invoke("ios-capture:prepare", event(main), {
		deviceToken: "phone",
		generation: 1,
		options: { deviceAudio: false, microphoneToken: null },
	})) as IOSCaptureSnapshot;
}

it("default-off registration, subscription and rejected discovery never spawn a helper", async () => {
	const h = await register(false);
	expect(await invoke("ios-capture:capabilities", event(h.main))).toEqual({ enabled: false });
	await invoke("ios-capture:subscribe", event(h.main));
	expect(await invoke("ios-capture:snapshot", event(h.main))).toMatchObject({
		phase: "unavailable",
	});
	await expect(invoke("ios-capture:discover", event(h.main))).rejects.toThrow(
		"UNSUPPORTED_PLATFORM",
	);
	expect(mocks.ensureBinary).not.toHaveBeenCalled();
	expect(mocks.helpers).toHaveLength(0);
});
it("registered IPC rejects foreign windows, subframes and documents before preparing or releasing inputs", async () => {
	const h = await register();
	const ready = await prepare(h.main);
	h.picker.webContents.mainFrame.url = "https://untrusted.example/";
	for (const untrusted of [
		event(h.editor),
		event(h.main, { senderFrame: { url: h.main.webContents.mainFrame.url } as never }),
		event(h.picker),
	]) {
		await expect(
			invoke("ios-capture:prepare", untrusted, {
				deviceToken: "phone",
				generation: 1,
				options: { deviceAudio: false, microphoneToken: null },
			}),
		).rejects.toThrow("INVALID_REQUEST");
		await expect(invoke("ios-capture:release", untrusted, ready.sessionId)).rejects.toThrow(
			"INVALID_REQUEST",
		);
		await expect(
			invoke("select-source", untrusted, {
				sourceType: "screen",
				id: "screen:1",
				name: "Screen",
			}),
		).rejects.toThrow("INVALID_REQUEST");
	}
	expect(h.controller.getSnapshot()).toMatchObject({
		phase: "ready",
		sessionId: ready.sessionId,
	});
	expect(
		mocks.helpers[0].requests.filter((request) => request.command === "prepare"),
	).toHaveLength(1);
	expect(mocks.helpers[0].requests.some((request) => request.command === "release")).toBe(false);
});
it("selecting a native device keeps the standalone picker alive through preparation", async () => {
	const h = await register();
	await invoke("ios-capture:discover", event(h.picker));
	await invoke("select-source", event(h.picker), mocks.device);
	expect(h.picker.close).not.toHaveBeenCalled();
	const prepared = await invoke("ios-capture:prepare", event(h.picker), {
		deviceToken: "phone",
		generation: 1,
		options: { deviceAudio: false, microphoneToken: null },
	});
	expect(prepared).toMatchObject({ phase: "ready", source: mocks.device });
});
it("blocks every active-session recovery action even when an earlier scan registered that UUID", async () => {
	const h = await register();
	const ready = await prepare(h.main);
	const id = ready.sessionId!;
	mocks.scan.mockResolvedValue([{ sessionId: id, status: "recoverable-video" }]);
	const state = h.controller.getSnapshot();
	const snapshot = vi
		.spyOn(h.controller, "getSnapshot")
		.mockReturnValue({ ...state, sessionId: null, phase: "idle" });
	await invoke("ios-capture:recovery-list", event(h.main));
	snapshot.mockRestore();
	await invoke("ios-capture:recovery-list", event(h.main));
	expect(mocks.scan.mock.calls.at(-1)?.[1]).toEqual(new Set([id]));
	for (const [channel, input] of [
		["recover", { sessionId: id, mode: "video-only" }],
		["recovery-discard", id],
		["recovery-folder", id],
		["diagnostics", id],
	] as const) {
		await expect(invoke(`ios-capture:${channel}`, event(h.main), input)).rejects.toThrow(
			"RECORDING_BUSY",
		);
	}
	expect(mocks.recover).not.toHaveBeenCalled();
	expect(mocks.resolveDirectory).not.toHaveBeenCalled();
	expect(mocks.discard).not.toHaveBeenCalled();
	expect(mocks.showMessageBox).not.toHaveBeenCalled();
});
it("rechecks active-session ownership after a recovery discard confirmation resolves", async () => {
	const h = await register();
	const ready = await prepare(h.main);
	const id = ready.sessionId!;
	const state = h.controller.getSnapshot();
	const snapshot = vi
		.spyOn(h.controller, "getSnapshot")
		.mockReturnValue({ ...state, sessionId: null, phase: "idle" });
	let confirm!: (value: { response: number }) => void;
	mocks.showMessageBox.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				confirm = resolve;
			}),
	);
	const discarding = invoke("ios-capture:recovery-discard", event(h.main), id);
	const failed = expect(discarding).rejects.toThrow("RECORDING_BUSY");
	await vi.waitFor(() => expect(mocks.showMessageBox).toHaveBeenCalledOnce());
	snapshot.mockRestore();
	confirm({ response: 1 });
	await failed;
	expect(mocks.discard).not.toHaveBeenCalled();
});
it("concurrent recovery IPC calls deliver one editor while file approval is pending", async () => {
	const h = await register();
	const result = recording("12345678-1234-4123-8123-123456789abc", "recovered-interruption");
	mocks.recover.mockResolvedValue(result);
	let approve!: () => void;
	mocks.approveRead.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				approve = resolve;
			}),
	);
	const first = invoke("ios-capture:recover", event(h.main), {
		sessionId: result.sessionId,
		mode: "video-only",
	});
	const second = invoke("ios-capture:recover", event(h.picker), {
		sessionId: result.sessionId,
		mode: "video-only",
	});
	await vi.waitFor(() => expect(mocks.approveRead).toHaveBeenCalledOnce());
	expect(h.createEditor).not.toHaveBeenCalled();
	approve();
	await Promise.all([first, second]);
	expect(h.createEditor).toHaveBeenCalledOnce();
	expect(
		h.main.webContents.send.mock.calls.filter(
			([channel]) => channel === "recording-session-changed",
		),
	).toHaveLength(1);
});
it("keeps prepared inputs when the picker closes with a subscribed launcher, then releases on last-client loss", async () => {
	const h = await register();
	await invoke("ios-capture:subscribe", event(h.main));
	await invoke("ios-capture:subscribe", event(h.picker));
	const ready = await prepare(h.picker);
	h.picker.webContents.emit("destroyed");
	await Promise.resolve();
	expect(h.controller.getSnapshot()).toMatchObject({
		phase: "ready",
		sessionId: ready.sessionId,
	});
	expect(mocks.helpers[0].shutdown).not.toHaveBeenCalled();
	h.main.webContents.emit("destroyed");
	await vi.waitFor(() =>
		expect(h.controller.getSnapshot()).toMatchObject({ phase: "idle", sessionId: null }),
	);
	expect(mocks.helpers[0].shutdown).toHaveBeenCalledOnce();
});
it("renderer crash stops an active take even when another subscribed window survives", async () => {
	const h = await register();
	await invoke("ios-capture:subscribe", event(h.main));
	await invoke("ios-capture:subscribe", event(h.picker));
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	expect(h.controller.getSnapshot().phase).toBe("recording");
	h.main.webContents.emit("render-process-gone");
	await vi.waitFor(() => expect(h.controller.getSnapshot().phase).toBe("interrupted"));
	expect(h.controller.getCommitted()?.captureMetadata.stopReason).toBe("renderer-loss");
	expect(mocks.helpers[0].requests.filter((request) => request.command === "stop")).toHaveLength(
		1,
	);
	expect(h.createEditor).toHaveBeenCalledOnce();
});
it("closing discovery does not report an unrelated desktop recording as stopped", async () => {
	const h = await register();
	const leases = await import("../recording/recordingLease");
	leases.beginDesktopRecording();
	try {
		await invoke("ios-capture:discovery-active", event(h.picker), true);
		await invoke("ios-capture:discover", event(h.picker));
		await invoke("ios-capture:discovery-active", event(h.picker), false);
		expect(mocks.helpers[0].shutdown).toHaveBeenCalledOnce();
		expect(leases.getRecordingLease()?.owner).toBe("desktop");
		expect(h.recordingChanged).not.toHaveBeenCalled();
	} finally {
		leases.endDesktopRecording();
	}
});
it("drops pending preview frames on reload without stopping an active take", async () => {
	const h = await register();
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	await invoke("ios-capture:preview-enabled", event(h.main), true);
	const preview = (sequence: number) =>
		mocks.helpers[0].preview!({
			generation: ready.generation,
			sequence,
			jpeg: new Uint8Array([1]),
		});
	const sent = () =>
		h.main.webContents.send.mock.calls
			.filter(([channel]) => channel === "ios-capture:preview")
			.map(([, frame]) => frame.sequence);
	preview(1);
	preview(2);
	expect(sent()).toEqual([1]);
	h.main.webContents.emit("did-navigate");
	preview(3);
	await invoke("ios-capture:preview-enabled", event(h.main), true);
	preview(4);
	expect(sent()).toEqual([1, 4]);
	expect(h.controller.getSnapshot()).toMatchObject({
		phase: "recording",
		sessionId: ready.sessionId,
	});
	await invoke("ios-capture:stop", event(h.main), ready.sessionId);
});

it("excludes a previous take from recovery while its movie is still being saved", async () => {
	const h = await register();
	const previous = "8fdcaa71-9c59-47a1-891f-22cc72c564a3";
	vi.spyOn(h.controller, "getSavingSessions").mockReturnValue(new Set([previous]));
	await invoke("ios-capture:recovery-list", event(h.main));
	expect(mocks.scan.mock.calls.at(-1)?.[1]).toEqual(new Set([previous]));
	await expect(invoke("ios-capture:recovery-discard", event(h.main), previous)).rejects.toThrow(
		"RECORDING_BUSY",
	);
	expect(mocks.discard).not.toHaveBeenCalled();
});

it("retries editor approval for the saved take without recording a second time", async () => {
	const h = await register();
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	mocks.approveRead.mockRejectedValueOnce(new Error("approval unavailable"));
	mocks.showMessageBox.mockResolvedValueOnce({ response: 0 });
	const result = await invoke("ios-capture:stop", event(h.main), ready.sessionId);
	expect(result).toMatchObject({ sessionId: ready.sessionId });
	expect(mocks.showMessageBox).toHaveBeenCalledOnce();
	expect(mocks.approveRead).toHaveBeenCalledTimes(2);
	expect(h.createEditor).toHaveBeenCalledOnce();
	expect(h.controller.getSnapshot().phase).toBe("completed");
});

it("can reveal a recovered movie when opening the editor fails", async () => {
	const h = await register();
	const result = recording("12345678-1234-4123-8123-123456789abc", "recovered-interruption");
	mocks.recover.mockResolvedValueOnce(result);
	h.createEditor.mockImplementationOnce(() => {
		throw new Error("editor unavailable");
	});
	mocks.showMessageBox.mockResolvedValueOnce({ response: 1 });
	await expect(
		invoke("ios-capture:recover", event(h.main), {
			sessionId: result.sessionId,
			mode: "video-only",
		}),
	).resolves.toEqual(result);
	expect(mocks.recover).toHaveBeenCalledOnce();
	expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith(result.videoPath);
	expect(mocks.discard).not.toHaveBeenCalled();
});

it("sets the new iOS session before reloading a clean editor after Retry", async () => {
	const h = await register(true, true);
	const state = await import("../state");
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	mocks.approveRead.mockRejectedValueOnce(new Error("approval unavailable"));
	mocks.showMessageBox.mockResolvedValueOnce({ response: 0 });
	const result = await invoke("ios-capture:stop", event(h.main), ready.sessionId);
	expect(state.setCurrentProjectPath).toHaveBeenCalledExactlyOnceWith(null);
	expect(state.setCurrentRecordingSession).toHaveBeenCalledExactlyOnceWith(result);
	expect(state.setCurrentRecordingSession).toHaveBeenCalledBefore(h.editor.reload);
	expect(h.editor.reload).toHaveBeenCalledOnce();
	expect(h.editor.focus).toHaveBeenCalledOnce();
	expect(h.createEditor).not.toHaveBeenCalled();
	expect(mocks.reveal).not.toHaveBeenCalled();
});

it("preserves unsaved edits or an active export and reveals the saved take", async () => {
	const h = await register(true, true);
	const state = await import("../state");
	h.canReload.mockReturnValue(false);
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	const result = (await invoke(
		"ios-capture:stop",
		event(h.main),
		ready.sessionId,
	)) as CommittedIOSRecording;
	expect(state.setCurrentProjectPath).not.toHaveBeenCalled();
	expect(state.setCurrentVideoPath).not.toHaveBeenCalled();
	expect(state.setCurrentRecordingSession).not.toHaveBeenCalled();
	expect(h.editor.reload).not.toHaveBeenCalled();
	expect(h.editor.focus).toHaveBeenCalledOnce();
	expect(h.editor.webContents.send).not.toHaveBeenCalledWith("recording-session-changed", result);
	expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith(result.videoPath);
	expect(h.controller.getSnapshot().phase).toBe("completed");
});

it("restores the original session after a failed reload and rechecks unsaved edits before Retry", async () => {
	const h = await register(true, true);
	const state = await import("../state");
	const result = recording("12345678-1234-4123-8123-123456789abc", "recovered-interruption");
	mocks.recover.mockResolvedValueOnce(result);
	h.editor.reload.mockImplementationOnce(() => {
		h.canReload.mockReturnValue(false);
		throw new Error("reload unavailable");
	});
	mocks.showMessageBox.mockResolvedValueOnce({ response: 0 });
	await invoke("ios-capture:recover", event(h.main), {
		sessionId: result.sessionId,
		mode: "video-only",
	});
	expect(h.editor.reload).toHaveBeenCalledOnce();
	expect(state.setCurrentProjectPath).toHaveBeenLastCalledWith("/existing.recordly");
	expect(state.setCurrentVideoPath).toHaveBeenLastCalledWith("/existing.mov");
	expect(state.currentRecordingSession).toEqual({ videoPath: "/existing.mov" });
	expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith(result.videoPath);
});

it("reveals a recovered movie without hiding the controls for a new take", async () => {
	const h = await register(true, true);
	const ready = await prepare(h.main);
	await invoke("ios-capture:start", event(h.main), ready.sessionId);
	const result = recording("12345678-1234-4123-8123-123456789abc", "recovered-interruption");
	mocks.recover.mockResolvedValueOnce(result);
	await invoke("ios-capture:recover", event(h.main), {
		sessionId: result.sessionId,
		mode: "video-only",
	});
	expect(h.main.hide).not.toHaveBeenCalled();
	expect(h.editor.reload).not.toHaveBeenCalled();
	expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith(result.videoPath);
	await invoke("ios-capture:stop", event(h.main), ready.sessionId);
	expect(h.editor.reload).toHaveBeenCalledOnce();
});

it("approves both tracks before delivering a recovered phone take with its webcam", async () => {
	const h = await register();
	const sessionId = "12345678-1234-4123-8123-123456789abc";
	const result = {
		...recording(sessionId, "recovered-interruption"),
		webcamPath: path.join(mocks.root, `ios-${sessionId}`, `ios-${sessionId}-webcam.webm`),
		timeOffsetMs: 186,
	};
	mocks.recover.mockResolvedValueOnce(result);
	h.createEditor.mockImplementationOnce(() => {
		expect(mocks.approveRead.mock.calls).toEqual([[result.videoPath], [result.webcamPath]]);
	});
	await invoke("ios-capture:recover", event(h.main), { sessionId, mode: "video-only" });
	expect(h.createEditor).toHaveBeenCalledOnce();
	expect(mocks.session).toEqual(result);
});

it.each([
	false,
	true,
])("publishes a late webcam only to the matching active editor (switched=%s)", async (switched) => {
	const h = await register();
	const { beginIOSWebcam, settleIOSWebcam } = await import("../recording/ios/webcam");
	const sessionId = "12345678-1234-4123-8123-123456789abc";
	const result = recording(sessionId);
	const directory = path.join(await fs.realpath(mocks.root), `ios-${sessionId}`);
	await fs.mkdir(directory);
	const storage = {
		directory,
		sessionId,
		journalPath: path.join(directory, "capture-journal.json"),
	};
	const source = await beginIOSWebcam(storage, 125);
	await fs.writeFile(source, "video");
	mocks.session = result;
	const late = await import("../recording/ios/lateWebcam");
	vi.spyOn(late, "linkCommittedIOSWebcam").mockResolvedValue(result.videoPath);
	if (switched)
		mocks.approveRead.mockImplementationOnce(async () => {
			mocks.session = { videoPath: "/new.mov" };
		});
	await settleIOSWebcam(source, source);
	if (switched) {
		expect(mocks.session).toEqual({ videoPath: "/new.mov" });
		expect(h.editor.webContents.send).not.toHaveBeenCalledWith(
			"recording-session-changed",
			expect.anything(),
		);
	} else {
		const updated = { ...result, webcamPath: source, timeOffsetMs: 125 };
		expect(mocks.session).toEqual(updated);
		expect(h.editor.webContents.send).toHaveBeenCalledWith(
			"recording-session-changed",
			updated,
		);
	}
});
