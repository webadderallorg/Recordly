import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
	generate: vi.fn(),
	trusted: vi.fn(),
	allowed: vi.fn(),
	detect: vi.fn(),
	remove: vi.fn(),
	pickFile: vi.fn(),
	approveLiteral: vi.fn(),
	approveSelected: vi.fn(),
	setProjectPath: vi.fn(),
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
			state.handlers.set(name, handler),
	},
	BrowserWindow: { getAllWindows: () => [] },
	dialog: { showOpenDialog: state.pickFile },
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: state.trusted }));
vi.mock("../captions/generate", () => ({
	detectRecordingSilenceIntervals: state.detect,
	generateAutoCaptionsFromVideo: state.generate,
}));
vi.mock("../captions/captionModels", () => ({
	deleteCaptionModel: state.remove,
	downloadCaptionModel: vi.fn(),
	getCaptionModelStatus: vi.fn(),
	sendCaptionModelDownloadProgress: vi.fn(),
}));
vi.mock("../captions/parakeetModel", () => ({
	deleteParakeetModel: state.remove,
	downloadParakeetModel: vi.fn(),
	getParakeetModelStatus: vi.fn(),
	sendParakeetModelDownloadProgress: vi.fn(),
}));
vi.mock("../captions/whisper", () => ({
	deleteWhisperSmallModel: state.remove,
	downloadWhisperSmallModel: vi.fn(),
	getWhisperSmallModelStatus: vi.fn(),
	sendWhisperModelDownloadProgress: vi.fn(),
}));
vi.mock("../constants", () => ({
	LEGACY_PROJECT_FILE_EXTENSIONS: [],
	PROJECT_FILE_EXTENSION: "recordly",
}));
vi.mock("../project/manager", () => ({
	hasProjectFileExtension: vi.fn(),
	isAllowedLocalReadPath: state.allowed,
	resolveApprovedLocalMediaPath: vi.fn(),
	loadProjectFromPath: vi.fn(),
	rememberApprovedLocalReadPath: state.approveSelected,
}));
vi.mock("../state", () => ({ setCurrentProjectPath: state.setProjectPath }));
vi.mock("../utils", () => ({
	approveUserPath: state.approveLiteral,
	getRecordingsDirPath: vi.fn().mockResolvedValue("/unavailable-recordings"),
	getDirectoryForDialog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./wallpaperVideo", () => ({ registerWallpaperVideoHandler: vi.fn() }));

import { registerCaptionHandlers } from "./captions";

beforeEach(() => {
	state.handlers.clear();
	state.detect.mockReset();
	state.allowed.mockReset();
	state.generate.mockReset();
	state.remove.mockReset();
	state.pickFile.mockReset();
	state.approveLiteral.mockClear();
	state.approveSelected.mockClear();
	state.setProjectPath.mockClear();
	registerCaptionHandlers();
});

it("prevents an editor hide while its project picker is open", async () => {
	const onEditorOpen = vi.fn();
	registerCaptionHandlers(onEditorOpen);
	const sender = {};
	state.pickFile.mockResolvedValue({ canceled: true });
	await state.handlers.get("open-video-file-picker")!({ sender }, { includeProjects: true });
	expect(onEditorOpen).toHaveBeenCalledExactlyOnceWith(sender);
	expect(onEditorOpen).toHaveBeenCalledBefore(state.pickFile);
});

it("approves a timeline import without clearing the open project path", async () => {
	state.pickFile.mockResolvedValue({ canceled: false, filePaths: ["/selected.mp4"] });
	const pick = state.handlers.get("open-video-file-picker")!;
	await expect(pick({}, { preserveProjectPath: true })).resolves.toMatchObject({
		success: true,
		kind: "media",
		path: "/selected.mp4",
	});
	expect(state.approveSelected).toHaveBeenCalledExactlyOnceWith("/selected.mp4");
	expect(state.pickFile).toHaveBeenCalledWith(
		expect.objectContaining({ defaultPath: undefined }),
	);
	expect(state.setProjectPath).not.toHaveBeenCalled();

	await expect(pick({})).resolves.toMatchObject({ success: true, kind: "media" });
	expect(state.approveLiteral).toHaveBeenCalledExactlyOnceWith("/selected.mp4");
	expect(state.setProjectPath).toHaveBeenCalledExactlyOnceWith(null);
});

it("blocks generation while another window removes a model, then releases the lock", async () => {
	let finish!: () => void;
	state.remove.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const removing = state.handlers.get("delete-caption-model")!({}, "whisper-base");
	expect(
		await state.handlers.get("generate-auto-captions")!({}, { captionModelId: "whisper-base" }),
	).toMatchObject({ success: false });
	expect(state.generate).not.toHaveBeenCalled();
	finish();
	expect(await removing).toEqual({ success: true });
	state.generate.mockResolvedValue({ cues: [], audioSourceLabel: "recording" });
	expect(
		await state.handlers.get("generate-auto-captions")!({}, { captionModelId: "whisper-base" }),
	).toMatchObject({ success: true });
});

it("blocks model removal during generation and releases the lock after generation failure", async () => {
	let fail!: (reason: Error) => void;
	state.generate.mockImplementationOnce(
		() =>
			new Promise((_resolve, reject) => {
				fail = reject;
			}),
	);
	const generation = state.handlers.get("generate-auto-captions")!(
		{},
		{ captionModelId: "whisper-base" },
	);
	expect(await state.handlers.get("delete-caption-model")!({}, "whisper-base")).toMatchObject({
		success: false,
	});
	expect(state.remove).not.toHaveBeenCalled();
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		fail(new Error("Transcription stopped"));
		expect(await generation).toMatchObject({ success: false });
	} finally {
		consoleError.mockRestore();
	}
	state.remove.mockResolvedValue(undefined);
	expect(await state.handlers.get("delete-caption-model")!({}, "whisper-base")).toEqual({
		success: true,
	});
});

it("requires a trusted window and an approved recording before analyzing silence", async () => {
	const detect = state.handlers.get("detect-recording-silence")!;
	const input = { videoPath: "/recording.mp4" };
	state.trusted.mockReturnValueOnce(false).mockReturnValue(true);
	state.allowed.mockReturnValueOnce(false).mockReturnValue(true);
	state.detect.mockResolvedValue([]);
	expect(await detect({}, input)).toMatchObject({ success: false });
	expect(state.allowed).not.toHaveBeenCalled();
	expect(await detect({}, input)).toMatchObject({ success: false });
	expect(state.detect).not.toHaveBeenCalled();
	expect(await detect({ sender: new EventEmitter() }, input)).toEqual({
		success: true,
		intervals: [],
	});
	expect(state.detect).toHaveBeenCalledOnce();
});
it("cancels only the requesting editor's audio scan and removes its listeners", async () => {
	const sender = new EventEmitter();
	state.trusted.mockReturnValue(true);
	state.allowed.mockReturnValue(true);
	state.detect.mockImplementation(
		(_path, _approve, _protect, signal: AbortSignal) =>
			new Promise((_resolve, reject) =>
				signal.addEventListener("abort", () => reject(signal.reason)),
			),
	);
	const pending = state.handlers.get("detect-recording-silence")!(
		{ sender },
		{ videoPath: "/recording.mp4" },
	);
	const cancel = state.handlers.get("cancel-recording-silence")!;
	await cancel({ sender: new EventEmitter() });
	expect(state.detect.mock.calls[0][3].aborted).toBe(false);
	await cancel({ sender });
	await expect(pending).resolves.toEqual({ success: false, canceled: true });
	expect(sender.listenerCount("destroyed")).toBe(0);
	expect(sender.listenerCount("render-process-gone")).toBe(0);
});
