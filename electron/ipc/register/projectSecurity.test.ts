import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	resolve: vi.fn(),
	buildUrl: vi.fn(),
	remember: vi.fn(),
	replace: vi.fn(),
	resolveSession: vi.fn(),
	persistSession: vi.fn(),
	recordingsDirPath: vi.fn(),
	chooseDirectory: vi.fn(),
	persistRecordingsDirectory: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { isPackaged: false, getPath: () => "/recordly-user", getAppPath: () => "/recordly" },
	ipcMain: { handle: vi.fn(), on: vi.fn() },
	BrowserWindow: { getAllWindows: () => [] },
	dialog: { showOpenDialog: mocks.chooseDirectory },
	shell: {},
}));
vi.mock("../../mediaServer", () => ({
	getMediaServerBaseUrl: () => "http://127.0.0.1:43822",
	buildMediaUrl: mocks.buildUrl,
}));
vi.mock("../../rendererServer", () => ({
	getPackagedRendererBaseUrl: () => "http://127.0.0.1:43820",
}));
vi.mock("../project/manager", () => ({
	resolveApprovedLocalMediaPath: mocks.resolve,
	rememberApprovedLocalReadPath: mocks.remember,
	replaceApprovedSessionLocalReadPaths: mocks.replace,
	persistRecordingsDirectorySetting: mocks.persistRecordingsDirectory,
}));
vi.mock("../utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("../utils")>()),
	getRecordingsDirPath: mocks.recordingsDirPath,
}));
vi.mock("../project/session", () => ({
	resolveRecordingSession: mocks.resolveSession,
	persistRecordingSessionManifest: mocks.persistSession,
}));

import { iosCaptureMetadata } from "../../../src/shared/__fixtures__/iosCaptureMetadata";
import { recordingEditorLoading } from "../../recordingEditorLoading";
import { registerProjectHandlers } from "./project";

let handlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
const frame = { url: "http://127.0.0.1:43820/?windowType=editor" };
const trusted = { sender: { mainFrame: frame }, senderFrame: frame } as Electron.IpcMainInvokeEvent;
beforeEach(() => {
	vi.mocked(ipcMain.handle).mockClear();
	vi.mocked(ipcMain.on).mockClear();
	mocks.resolve.mockReset().mockResolvedValue("/approved/video.mp4");
	mocks.buildUrl.mockReset().mockReturnValue("http://127.0.0.1:43822/video?token=capability");
	mocks.remember.mockClear();
	mocks.replace.mockClear();
	mocks.resolveSession.mockReset().mockResolvedValue(null);
	mocks.persistSession.mockReset().mockResolvedValue(undefined);
	mocks.recordingsDirPath.mockReset();
	mocks.chooseDirectory.mockReset();
	mocks.persistRecordingsDirectory.mockReset().mockResolvedValue(undefined);
	registerProjectHandlers();
	handlers = new Map(vi.mocked(ipcMain.handle).mock.calls);
});

it("lets a user replace an unavailable recordings folder", async () => {
	const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-folder-picker-"));
	try {
		const unavailable = path.join(temporary, "not-a-directory");
		await fs.writeFile(unavailable, "unavailable");
		const current = path.join(unavailable, "recordings");
		const selected = path.join(temporary, "new-recordings");
		mocks.recordingsDirPath.mockResolvedValue(current);
		mocks.chooseDirectory.mockResolvedValue({ canceled: false, filePaths: [selected] });

		await expect(handlers.get("get-recordings-directory")!(trusted)).resolves.toMatchObject({
			success: true,
			path: current,
		});
		await expect(handlers.get("choose-recordings-directory")!(trusted)).resolves.toMatchObject({
			success: true,
			path: selected,
		});
		expect(mocks.chooseDirectory).toHaveBeenCalledWith(
			expect.objectContaining({
				defaultPath: undefined,
				properties: expect.arrayContaining(["openDirectory"]),
			}),
		);
		expect((await fs.stat(selected)).isDirectory()).toBe(true);
		expect(mocks.persistRecordingsDirectory).toHaveBeenCalledExactlyOnceWith(selected);
	} finally {
		await fs.rm(temporary, { recursive: true, force: true });
	}
});

it.each([
	true,
	false,
])("preserves project audio approvals only when keeping the project (preserve=%s)", async (preserveProjectPath) => {
	const result = await handlers.get("set-current-video-path")!(trusted, "/recording.mp4", {
		preserveProjectPath,
	});
	expect(result).toMatchObject({ success: true });
	if (preserveProjectPath) {
		expect(mocks.replace).not.toHaveBeenCalled();
		expect(mocks.remember).toHaveBeenCalledWith("/recording.mp4");
	} else {
		expect(mocks.replace).toHaveBeenCalledWith(["/recording.mp4", null]);
	}
});

it("rewrites the session manifest on open only when the capture kind changes", async () => {
	mocks.resolveSession.mockResolvedValue({
		videoPath: "/recording.mp4",
		webcamPath: null,
		timeOffsetMs: 0,
		captureSourceKind: "window",
	});
	const open = handlers.get("set-current-video-path")!;

	expect(await open(trusted, "/recording.mp4")).toMatchObject({ success: true });
	expect(await open(trusted, "/recording.mp4", { captureSourceKind: "window" })).toMatchObject({
		success: true,
	});
	expect(mocks.persistSession).not.toHaveBeenCalled();

	await open(trusted, "/recording.mp4", { captureSourceKind: "screen" });
	expect(mocks.persistSession).toHaveBeenCalledWith(
		expect.objectContaining({ captureSourceKind: "screen" }),
	);
});

it("rejects every project channel for foreign and embedded frames before performing work", async () => {
	expect(handlers.size).toBeGreaterThan(20);
	for (const foreign of [false, true]) {
		const senderFrame = { url: foreign ? "https://foreign.test/" : frame.url };
		const event = {
			sender: foreign ? { mainFrame: senderFrame } : trusted.sender,
			senderFrame,
		} as Electron.IpcMainInvokeEvent;
		for (const handler of handlers.values()) {
			expect(await handler(event, "/approved/video.mp4")).toEqual({ success: false });
		}
	}
	expect(mocks.resolve).not.toHaveBeenCalled();
	expect(mocks.buildUrl).not.toHaveBeenCalled();
});

it("mints media capabilities only for a trusted document and approved canonical path", async () => {
	const getUrl = handlers.get("get-local-media-url")!;
	expect(await getUrl(trusted, "/approved/video.mp4")).toMatchObject({ success: true });
	expect(mocks.buildUrl).toHaveBeenCalledWith("http://127.0.0.1:43822", "/approved/video.mp4");
	mocks.buildUrl.mockClear();
	mocks.resolve.mockResolvedValueOnce(null);
	expect(await getUrl(trusted, "/private/file.txt")).toEqual({ success: false });
	expect(await getUrl(trusted, {})).toEqual({ success: false });
	expect(mocks.buildUrl).not.toHaveBeenCalled();
});

it("keeps abandoned restores inert and accepts a prepared session only in its original context", async () => {
	const open = handlers.get("set-current-video-path")!;
	const prepare = handlers.get("prepare-checkpoint-media")!;
	const listener = vi
		.mocked(ipcMain.on)
		.mock.calls.find(([channel]) => channel === "commit-checkpoint-media")![1];
	const commit = (token: string) => {
		const event = { ...trusted, returnValue: undefined };
		listener(event, token);
		return event.returnValue;
	};
	const session = handlers.get("get-current-recording-session")!;
	await open(trusted, "/before.mp4");
	const first = await prepare(trusted, { videoPath: "/approved/video.mp4" });
	expect(first.success).toBe(true);
	expect(await session(trusted)).toMatchObject({ session: { videoPath: "/before.mp4" } });
	await open(trusted, "/newer.mp4");
	expect(commit(first.token)).toBe(false);
	expect(await session(trusted)).toMatchObject({ session: { videoPath: "/newer.mp4" } });
	const second = await prepare(trusted, {
		videoPath: "/approved/video.mp4",
		captureMetadata: iosCaptureMetadata,
	});
	expect(commit(second.token)).toBe(true);
	expect(await session(trusted)).toMatchObject({
		session: { videoPath: "/approved/video.mp4", captureMetadata: iosCaptureMetadata },
	});
	expect(commit(second.token)).toBe(false);
	expect(mocks.persistSession).not.toHaveBeenCalled();
});

it("prefers validated checkpoint metadata over a stale sidecar and rejects malformed overrides", async () => {
	const videoPath = "/approved/video.mp4";
	const sidecar = { ...iosCaptureMetadata, deviceAudioRecorded: true };
	mocks.resolveSession.mockResolvedValue({ videoPath, captureMetadata: sidecar });
	const prepare = handlers.get("prepare-checkpoint-media")!;
	const valid = await prepare(trusted, { videoPath, captureMetadata: iosCaptureMetadata });
	expect(valid.session.captureMetadata).toEqual(iosCaptureMetadata);
	const malformed = await prepare(trusted, {
		videoPath,
		captureMetadata: { ...iosCaptureMetadata, extra: "unsupported" },
	});
	expect(malformed.session.captureMetadata).toEqual(sidecar);
});

it("preserves external media approvals and binds the reveal to the blocked owner", async () => {
	const owner = { ...trusted, sender: { ...trusted.sender, id: 42 } };
	recordingEditorLoading.begin(42);
	recordingEditorLoading.blockHandoff(42);
	const completed = recordingEditorLoading.wait();
	try {
		await handlers.get("set-current-video-path")!(owner, "/new.mp4");
		expect(mocks.replace).not.toHaveBeenCalled();
		await handlers.get("set-current-recording-session")!(
			trusted,
			{ videoPath: "/old.mp4" },
			{ preserveProjectPath: true },
		);
	} finally {
		recordingEditorLoading.finish(42);
	}
	expect(await completed).toEqual({ videoPath: "/new.mp4" });
});

it("keeps the new take's reveal when the same HUD finishes the retained editor's webcam", async () => {
	const owner = { ...trusted, sender: { ...trusted.sender, id: 42 } };
	const update = handlers.get("set-current-recording-session")!;
	await update(owner, { videoPath: "/old.mp4" });
	recordingEditorLoading.begin(42);
	recordingEditorLoading.blockHandoff(42);
	const completed = recordingEditorLoading.wait();
	try {
		await update(owner, { videoPath: "/new.mp4" });
		await update(
			owner,
			{ videoPath: "/old.mp4", webcamPath: "/late.mp4" },
			{ supplemental: true },
		);
		expect(await handlers.get("get-current-recording-session")!(trusted)).toMatchObject({
			session: { videoPath: "/old.mp4", webcamPath: "/late.mp4" },
		});
	} finally {
		recordingEditorLoading.finish(42);
	}
	expect(await completed).toEqual({ videoPath: "/new.mp4" });
});

it("persists late sidecars without adopting a recording after the editor kept another project", async () => {
	const update = handlers.get("set-current-recording-session")!;
	await update(trusted, { videoPath: "/current.mp4" });
	mocks.remember.mockClear();
	await update(
		trusted,
		{ videoPath: "/background.mp4", webcamPath: "/webcam.mp4" },
		{ supplemental: true },
	);
	expect(mocks.persistSession).toHaveBeenLastCalledWith(
		expect.objectContaining({ videoPath: "/background.mp4", webcamPath: "/webcam.mp4" }),
	);
	expect(mocks.remember).not.toHaveBeenCalled();
	expect(await handlers.get("get-current-recording-session")!(trusted)).toMatchObject({
		session: { videoPath: "/current.mp4" },
	});
});

it("does not restore a removed webcam after delayed approval", async () => {
	const update = handlers.get("set-current-recording-session")!;
	const pending = Promise.withResolvers<void>();
	mocks.remember.mockReturnValueOnce(pending.promise);
	const videoPath = "/recordings/capture.mp4";
	mocks.remember.mockClear();
	const earlier = update(trusted, { videoPath, webcamPath: "/camera.mp4" });
	await vi.waitFor(() => expect(mocks.remember).toHaveBeenCalledOnce());
	await update(trusted, { videoPath, webcamPath: null });
	pending.resolve();
	await earlier;
	expect(mocks.persistSession).toHaveBeenLastCalledWith(
		expect.objectContaining({ videoPath, webcamPath: null }),
	);
});

it("marks an explicit phone camera removal for subsequent imports", async () => {
	const update = handlers.get("set-current-recording-session")!;
	await update(trusted, {
		videoPath: "/recordings/phone.mov",
		captureMetadata: iosCaptureMetadata,
		webcamPath: null,
	});
	expect(mocks.persistSession).toHaveBeenLastCalledWith(
		expect.objectContaining({ webcamRemoved: true }),
	);
});

it("opens identical device metadata on read-only media but persists changed metadata", async () => {
	const videoPath = "/approved/phone.mov";
	const open = handlers.get("set-current-video-path")!;
	const { format, ...rest } = iosCaptureMetadata;
	mocks.resolveSession.mockResolvedValue({ videoPath, captureMetadata: { format, ...rest } });
	mocks.persistSession.mockRejectedValue(new Error("EROFS"));
	await expect(
		open(trusted, videoPath, { captureMetadata: iosCaptureMetadata }),
	).resolves.toMatchObject({ success: true });
	expect(mocks.persistSession).not.toHaveBeenCalled();
	const changed = { ...iosCaptureMetadata, narrationRecorded: true };
	await expect(open(trusted, videoPath, { captureMetadata: changed })).rejects.toThrow("EROFS");
	expect(mocks.persistSession).toHaveBeenCalledWith(
		expect.objectContaining({ captureMetadata: changed }),
	);
});

it("limits device metadata lookup to approved media", async () => {
	const read = handlers.get("get-recording-capture-metadata")!;
	mocks.resolve.mockResolvedValueOnce(null);
	expect(await read(trusted, "/not-approved.mov")).toEqual({ success: false });
	expect(mocks.resolveSession).not.toHaveBeenCalled();
	mocks.resolveSession.mockResolvedValue({ captureMetadata: iosCaptureMetadata });
	expect(await read(trusted, "/approved/alias.mov")).toEqual({
		success: true,
		captureMetadata: iosCaptureMetadata,
	});
	expect(mocks.resolveSession).toHaveBeenCalledWith("/approved/video.mp4");
});

it("retains capture metadata across webcam updates only on the same recording", async () => {
	const update = handlers.get("set-current-recording-session")!;
	const videoPath = "/approved/phone.mov";
	await update(trusted, { videoPath, captureMetadata: iosCaptureMetadata });
	await update(trusted, {
		videoPath,
		webcamPath: "/approved/camera.mov",
		captureMetadata: { invalid: true },
	});
	expect(mocks.persistSession).toHaveBeenLastCalledWith(
		expect.objectContaining({ captureMetadata: iosCaptureMetadata }),
	);
	await update(trusted, { videoPath: "/desktop.mp4" });
	expect(mocks.persistSession.mock.lastCall?.[0].captureMetadata).toBeUndefined();
});
