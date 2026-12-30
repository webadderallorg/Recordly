import { EventEmitter } from "node:events";
import path from "node:path";
import { ipcMain } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import {
	currentProjectPath,
	currentRecordingSession,
	currentVideoPath,
	retainEditorSavePath,
	setCurrentProjectPath,
	setCurrentRecordingSession,
	setCurrentVideoPath,
} from "../state";

const mocks = vi.hoisted(() => ({
	getProjectsDir: vi.fn(),
	listRecordings: vi.fn(),
	load: vi.fn(),
	resumeEditor: vi.fn(),
	relink: vi.fn(),
	prepareDeletion: vi.fn(),
	protectedSources: vi.fn(),
	removableSources: vi.fn(),
	trashProjects: vi.fn(),
	trashSources: vi.fn(),
	removed: vi.fn(),
	uses: vi.fn(),
	write: vi.fn(),
	exclusive: vi.fn(),
	thumbnail: vi.fn(),
	recent: vi.fn(),
	saveRecent: vi.fn(),
	unlink: vi.fn(),
	rm: vi.fn(),
	readdir: vi.fn(),
	stat: vi.fn(),
	readFile: vi.fn(),
	create: vi.fn(),
	saveDialog: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { isPackaged: false, getPath: () => "/recordly-user", getAppPath: () => "/recordly" },
	ipcMain: { handle: vi.fn(), on: vi.fn() },
	BrowserWindow: {},
	dialog: { showSaveDialog: mocks.saveDialog },
	shell: {},
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: () => true }));
vi.mock("../../nativeI18n", () => ({ nativeT: (key: string) => key }));
vi.mock("../../mediaServer", () => ({ getMediaServerBaseUrl: vi.fn(), buildMediaUrl: vi.fn() }));
vi.mock("node:fs/promises", () => ({
	unlink: mocks.unlink,
	lstat: vi.fn().mockRejectedValue({ code: "ENOENT" }),
	default: {
		readdir: mocks.readdir,
		writeFile: vi.fn(async () => {}),
		stat: mocks.stat,
		readFile: mocks.readFile,
		realpath: vi.fn(async (value: string) => value),
		unlink: mocks.unlink,
		rm: mocks.rm,
	},
}));
vi.mock("../project/projectAccess", () => ({
	withStableProjectNames: (task: () => Promise<unknown>) => task(),
	withProjectAccess: (_operation: string, _file: string, task: () => Promise<unknown>) => task(),
}));
vi.mock("../project/atomicSave", () => ({
	queueProjectWrite: (_path: string, work: () => Promise<unknown>) => work(),
	createProjectFileExclusively: mocks.exclusive,
	writeProjectFileAtomically: mocks.write,
	getProjectBackupPath: (value: string) => `${value}.backup`,
	getProjectBackupPaths: (value: string) => [`${value}.backup`, `${value}.bak`],
}));
vi.mock("../project/createUntitledProject", () => ({ createUntitledProject: mocks.create }));
vi.mock("../project/relinkRecording", () => ({ relinkProjectRecording: mocks.relink }));
vi.mock("../project/manager", () => ({
	getProjectsDir: mocks.getProjectsDir,
	loadProjectFromPath: mocks.load,
	listProjectLibraryEntries: async () => ({ entries: [] }),
	isTrustedProjectPath: (value: unknown) => value === currentProjectPath,
	isPathInsideDirectory: (value: string) => value.startsWith(projectsDirectory + path.sep),
	saveProjectThumbnail: mocks.thumbnail,
	rememberRecentProject: mocks.recent,
	getProjectThumbnailPath: (value: string) => `${value}.png`,
	getProjectThumbnailPaths: (value: string) => [`${value}.png`],
	updateRecentProjectPaths: async (update: (paths: string[]) => string[] | Promise<string[]>) =>
		mocks.saveRecent(await update([projectAPath, projectBPath])),
	forgetPendingProjectCopy: vi.fn(),
}));
vi.mock("../project/libraryDeletion", () => ({
	prepareLibraryDeletion: mocks.prepareDeletion,
	protectedLibrarySources: mocks.protectedSources,
	removableLibrarySources: mocks.removableSources,
	recordingUsesSources: mocks.uses,
}));
vi.mock("../project/trashProjects", () => ({ trashLibraryProjects: mocks.trashProjects }));
vi.mock("../recording/library", () => ({
	listRecordings: mocks.listRecordings,
	resolveRecordingTake: async (file: string) => file,
	setRecordingsRemoved: mocks.removed,
	trashRecordingSources: mocks.trashSources,
}));

import { registerProjectHandlers } from "./project";

const projectAPath = path.resolve("/projects/A.recordly");
const projectBPath = path.resolve("/projects/B.recordly");
const projectsDirectory = path.resolve("/projects");
const savedProjectPath = path.resolve("/projects/Saved.recordly");

let handlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
const event = {} as Electron.IpcMainInvokeEvent;
const project = { projectId: "A", videoPath: "/video/shared.mp4" };
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((finish) => {
		resolve = finish;
	});
	return { promise, resolve };
}
beforeEach(() => {
	vi.clearAllMocks();
	mocks.readdir.mockResolvedValue([]);
	mocks.stat.mockReset().mockRejectedValue({ code: "ENOENT" });
	mocks.readFile.mockReset();
	mocks.unlink.mockResolvedValue(undefined);
	mocks.rm.mockResolvedValue(undefined);
	mocks.getProjectsDir.mockReset().mockResolvedValue(projectsDirectory);
	mocks.write.mockReset().mockResolvedValue(undefined);
	mocks.exclusive.mockReset().mockImplementation(mocks.write);
	mocks.thumbnail.mockReset().mockResolvedValue(undefined);
	mocks.recent.mockReset().mockResolvedValue(undefined);
	mocks.create.mockReset().mockResolvedValue(path.resolve("/projects/Untitled Project.recordly"));
	mocks.saveDialog.mockReset().mockResolvedValue({ filePath: savedProjectPath });
	setCurrentProjectPath(projectAPath);
	setCurrentVideoPath(project.videoPath);
	registerProjectHandlers(mocks.resumeEditor);
	handlers = new Map(vi.mocked(ipcMain.handle).mock.calls);
});

it.each([
	undefined,
	"agent",
])("cancels a pending HUD hide before opening a project via %s", async (source) => {
	const open = handlers.get("open-project-file-at-path")!;
	mocks.load.mockResolvedValue({ success: true });
	await open(event, projectBPath, source);
	expect(mocks.resumeEditor).toHaveBeenCalledBefore(mocks.load);
});

it("keeps the editor visible while locating missing media", async () => {
	mocks.relink.mockResolvedValue({ success: false, canceled: true });
	await handlers.get("relink-project-recording")!(event, projectBPath);
	expect(mocks.resumeEditor).toHaveBeenCalledBefore(mocks.relink);
});

it("saves the open project even when the default library volume is unavailable", async () => {
	const external = path.resolve("/external/Current.recordly");
	setCurrentProjectPath(external);
	mocks.getProjectsDir.mockRejectedValue(new Error("EPERM: library unavailable"));
	const save = handlers.get("save-project-file")!;
	expect(await save(event, project, "Current", external)).toMatchObject({
		success: true,
		path: external,
	});
	expect(mocks.write).toHaveBeenCalledExactlyOnceWith(external, expect.any(String));
});

it("still rejects other files outside the default library", async () => {
	const save = handlers.get("save-project-file")!;
	expect(
		await save(event, project, "Other", path.resolve("/external/Other.recordly")),
	).toMatchObject({ success: false });
	expect(mocks.write).not.toHaveBeenCalled();
});

it.each([
	"existing",
	"dialog",
	"copy",
	"rename",
])("keeps a committed %s save when thumbnail and recent history writes fail", async (mode) => {
	mocks.thumbnail.mockRejectedValueOnce(new Error("Thumbnail unavailable"));
	mocks.recent.mockRejectedValueOnce(new Error("History unavailable"));
	const target = mode === "existing" ? projectAPath : savedProjectPath;
	const result =
		mode === "copy" || mode === "rename"
			? await handlers.get("save-project-file-named")!(event, project, "Saved", null, mode)
			: await handlers.get("save-project-file")!(
					event,
					project,
					"Saved",
					mode === "existing" ? projectAPath : undefined,
				);
	expect(result).toMatchObject({
		success: true,
		path: target,
		warning: expect.stringContaining("History unavailable"),
	});
	expect(currentProjectPath).toBe(target);
	expect(mocks.write).toHaveBeenCalledExactlyOnceWith(target, expect.any(String));
	expect(mocks.recent).toHaveBeenCalledWith(target);
	expect(mocks.thumbnail).toHaveBeenCalled();
});

it("rejects a primary collision even without a checkpoint sidecar", async () => {
	mocks.exclusive.mockRejectedValueOnce(Object.assign(Error("exists"), { code: "EEXIST" }));
	mocks.readFile.mockResolvedValue(JSON.stringify(project));
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(result.success).toBe(false);
	expect(result.message).toContain("inspect both projects");
	expect(mocks.rm).not.toHaveBeenCalled();
	expect(mocks.exclusive).toHaveBeenCalledExactlyOnceWith(savedProjectPath, expect.any(String));
	expect(mocks.write).not.toHaveBeenCalled();
	expect(mocks.unlink).not.toHaveBeenCalled();
});
it("does not write a same-ID copy with independent checkpoint history", async () => {
	mocks.exclusive.mockRejectedValueOnce(Object.assign(Error("exists"), { code: "EEXIST" }));
	mocks.readFile.mockResolvedValue(JSON.stringify(project));
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(result.success).toBe(false);
	expect(mocks.write).not.toHaveBeenCalled();
	expect(mocks.unlink).not.toHaveBeenCalled();
});
it("detaches an orphan checkpoint only after claiming a vacant name", async () => {
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(result.success).toBe(true);
	expect(mocks.rm).toHaveBeenCalledWith(savedProjectPath + ".backup.checkpoint-id", {
		force: true,
	});
	expect(mocks.exclusive).toHaveBeenCalledBefore(mocks.rm);
});

it("adopts a renamed project when retiring its previous history entry fails", async () => {
	mocks.saveRecent.mockRejectedValueOnce(new Error("History unavailable"));
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(projectAPath);
	expect(result).toMatchObject({
		success: true,
		path: savedProjectPath,
		warning: expect.stringContaining("History unavailable"),
	});
	expect(currentProjectPath).toBe(savedProjectPath);
});

it("reports a failed project write without updating caches or deleting the source", async () => {
	mocks.write.mockRejectedValueOnce(new Error("ENOSPC"));
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(result).toMatchObject({ success: false, error: expect.stringContaining("ENOSPC") });
	expect(mocks.thumbnail).not.toHaveBeenCalled();
	expect(mocks.recent).not.toHaveBeenCalled();
	expect(mocks.unlink).not.toHaveBeenCalled();
	expect(currentProjectPath).toBe(projectAPath);
});

it.each([
	"rename",
	"copy",
])("keeps the original named %s source when a new project opens during directory lookup", async (mode) => {
	const directory = deferred<string>();
	mocks.getProjectsDir.mockReturnValueOnce(directory.promise);
	const saving = handlers.get("save-project-file-named")!(event, project, "Saved", null, mode);
	// Both projects use the same recording, so source-video equality cannot distinguish them.
	setCurrentProjectPath(projectBPath);
	directory.resolve(projectsDirectory);
	expect(await saving).toMatchObject({ success: true, path: savedProjectPath });
	expect(currentProjectPath).toBe(projectBPath);
	expect(mocks.unlink).not.toHaveBeenCalled();
	expect(mocks.unlink).not.toHaveBeenCalledWith(projectBPath);
});

it.each([
	"existing",
	"dialog",
	"create",
])("does not replace a newly opened project after an in-flight %s save", async (mode) => {
	const directory = deferred<string>();
	mocks.getProjectsDir.mockReturnValueOnce(directory.promise);
	const saving =
		mode === "create"
			? handlers.get("create-project-file")!(event, project)
			: handlers.get("save-project-file")!(
					event,
					project,
					"Saved",
					mode === "existing" ? projectAPath : undefined,
				);
	setCurrentProjectPath(projectBPath);
	directory.resolve(projectsDirectory);
	expect(await saving).toMatchObject({ success: true });
	expect(currentProjectPath).toBe(projectBPath);
});

it("preserves a reopened original path while an older named save completes", async () => {
	const writing = deferred<void>();
	mocks.write.mockReturnValueOnce(writing.promise);
	const saving = handlers.get("save-project-file-named")!(event, project, "Saved", null, "copy");
	await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled());
	setCurrentProjectPath(projectBPath);
	setCurrentProjectPath(projectAPath);
	writing.resolve();
	expect(await saving).toMatchObject({ success: true });
	expect(currentProjectPath).toBe(projectAPath);
});

it.each([
	"rename",
	"copy",
])("still selects the saved project in an uninterrupted named %s", async (mode) => {
	expect(
		await handlers.get("save-project-file-named")!(event, project, "Saved", null, mode),
	).toMatchObject({ success: true, path: savedProjectPath });
	expect(currentProjectPath).toBe(savedProjectPath);
	if (mode === "rename") expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(projectAPath);
	else expect(mocks.unlink).not.toHaveBeenCalled();
});

it("does not authorize overwriting the newly opened project's file as the old save source", async () => {
	const directory = deferred<string>();
	mocks.getProjectsDir.mockReturnValueOnce(directory.promise);
	mocks.stat.mockResolvedValue({});
	mocks.readFile.mockResolvedValue(JSON.stringify({ ...project, projectId: "B" }));
	const saving = handlers.get("save-project-file-named")!(event, project, "B", null, "rename");
	setCurrentProjectPath(projectBPath);
	directory.resolve(projectsDirectory);
	expect(await saving).toMatchObject({ success: false });
	expect(mocks.write).not.toHaveBeenCalled();
	expect(mocks.unlink).not.toHaveBeenCalled();
	expect(currentProjectPath).toBe(projectBPath);
});

it("does not adopt an old save after loading another project from the same path", async () => {
	const writing = deferred<void>();
	mocks.write.mockReturnValueOnce(writing.promise);
	const saving = handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled());
	setCurrentRecordingSession({ videoPath: project.videoPath });
	writing.resolve();
	expect(await saving).toMatchObject({ success: true });
	expect(currentProjectPath).toBe(projectAPath);
	expect(mocks.unlink).not.toHaveBeenCalled();
});

it("invalidates a pending save as soon as the same recording starts loading again", async () => {
	const writing = deferred<void>();
	mocks.write.mockReturnValueOnce(writing.promise);
	const saving = handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled());
	// A same-video load sets the source before awaiting its recording manifest.
	setCurrentVideoPath(project.videoPath);
	writing.resolve();
	expect(await saving).toMatchObject({ success: true });
	expect(currentProjectPath).toBe(projectAPath);
	expect(mocks.unlink).not.toHaveBeenCalled();
});

it("checks recording ownership before staging Remove but always allows Undo", async () => {
	const remove = handlers.get("set-recordings-removed")!;
	const files = ["/recordings/video.mp4"];
	mocks.protectedSources.mockResolvedValue(new Set(files));
	mocks.removed.mockImplementationOnce((_paths, _removed, isProtected) => {
		if (isProtected("/recordings/video.mic.wav")) throw Error("protected");
	});
	mocks.uses.mockReturnValueOnce(true);
	expect(await remove(event, files, true)).toMatchObject({ success: false });
	expect(mocks.uses).toHaveBeenCalledWith("/recordings/video.mic.wav", new Set(files));
	expect(await remove(event, files, true)).toMatchObject({ success: true });
	expect(await remove(event, files, false)).toMatchObject({ success: true });
	expect(mocks.protectedSources).toHaveBeenCalledTimes(2);
	expect(mocks.removed).toHaveBeenLastCalledWith(files, false);
});

it("retries transient deletion marker cleanup without repeating removal", async () => {
	vi.useFakeTimers();
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		mocks.rm.mockRejectedValueOnce(Error("busy"));
		const remove = handlers.get("set-recordings-removed")!;
		expect(await remove(event, ["/recordings/take.mp4"], true)).toMatchObject({
			success: true,
		});
		await vi.advanceTimersByTimeAsync(1000);
		expect(mocks.rm).toHaveBeenCalledTimes(2);
		expect(mocks.rm.mock.calls[0]).toEqual(mocks.rm.mock.calls[1]);
		expect(mocks.removed).toHaveBeenCalledOnce();
	} finally {
		warn.mockRestore();
		vi.useRealTimers();
	}
});

it("does not trash a project if the required recording is not removable", async () => {
	const take = path.resolve("/recordings/recording-1.mp4");
	setCurrentVideoPath(take);
	const session = { videoPath: take, webcamPath: "/cam.mp4", timeOffsetMs: 123 };
	setCurrentRecordingSession(session);
	mocks.prepareDeletion.mockResolvedValueOnce({
		preservedSources: [take],
		sourceOwners: { [path.resolve("/other/recording-1.mp4")]: [projectAPath] },
	});
	const result = await handlers.get("trash-project-files")!(event, [projectAPath], {
		includeSources: true,
		requiredSource: take,
	});
	expect(result).toMatchObject({ success: false, deleted: [] });
	expect(mocks.trashProjects).not.toHaveBeenCalled();
	expect(currentRecordingSession).toBe(session);
	expect(currentVideoPath).toBe(take);
	setCurrentRecordingSession(null);
	expect(mocks.trashSources).not.toHaveBeenCalled();
});

it("limits retake deletion to the capture and generated tracks even with imported library audio", async () => {
	const base = path.resolve("/recordings/recording-1");
	const take = base + ".mp4";
	const own = [take, base + ".mic.wav", base + ".system.m4a", base + "-webcam.webm"];
	const foreign = [
		path.resolve("/recordings/song.mp3"),
		base + ".mic.backup.wav",
		base + "0.mp4",
	];
	setCurrentVideoPath(take);
	setCurrentRecordingSession({ videoPath: take });
	mocks.listRecordings.mockResolvedValueOnce([...own, ...foreign].map((path) => ({ path })));
	mocks.prepareDeletion.mockImplementationOnce(async (_, deps) => {
		const files = await deps.recordings();
		return {
			preservedSources: [],
			sourceOwners: Object.fromEntries(
				files.map(({ path }: { path: string }) => [path, [projectAPath]]),
			),
		};
	});
	mocks.trashProjects.mockResolvedValueOnce({ deleted: [projectAPath], errors: [] });
	mocks.protectedSources.mockResolvedValueOnce(new Set());
	mocks.removableSources.mockImplementationOnce((owners) => ({
		removable: Object.keys(owners),
		kept: [],
	}));
	mocks.trashSources
		.mockResolvedValueOnce({ deleted: [take], errors: [] })
		.mockResolvedValueOnce({ deleted: own.slice(1), errors: [] });
	const result = await handlers.get("trash-project-files")!(event, [projectAPath], {
		includeSources: true,
		requiredSource: take,
	});
	expect(result.sourcesDeleted).toEqual(own);
	expect(result.sourcesKept).toEqual([]);
	expect(mocks.trashSources.mock.calls.flatMap(([paths]) => paths)).toEqual(own);
});

it("keeps source media while an MCP copy is publishing after Trash", async () => {
	const source = "/recordings/take.mp4";
	mocks.prepareDeletion.mockResolvedValue({
		preservedSources: [],
		sourceOwners: { [source]: [projectAPath] },
	});
	mocks.trashProjects.mockResolvedValue({ deleted: [projectAPath], errors: [] });
	mocks.readdir.mockResolvedValueOnce([
		`.recordly-write-${process.pid}-a24e2910-4dc8-417a-947b-c4e8ef7813d2.tmp`,
	]);
	const result = await handlers.get("trash-project-files")!(event, [projectAPath], {
		includeSources: true,
	});
	expect(result).toMatchObject({
		success: false,
		deleted: [projectAPath],
		sourcesKept: [source],
	});
	expect(mocks.trashSources).not.toHaveBeenCalled();
});

it("rolls back the new name if orphan cleanup fails", async () => {
	mocks.rm.mockRejectedValueOnce(new Error("unavailable"));
	const result = await handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	expect(result.success).toBe(false);
	expect(mocks.unlink).toHaveBeenCalledExactlyOnceWith(savedProjectPath);
	expect(currentProjectPath).toBe(projectAPath);
});

it("counts a newly protected source once when another media deletion fails", async () => {
	const selected = projectAPath;
	const protectedSource = "/video/newly-protected.mp4",
		failedSource = "/video/delete-failed.mp4";
	mocks.prepareDeletion.mockResolvedValue({
		preservedSources: ["/video/already-protected.mp4"],
		sourceOwners: { [protectedSource]: [selected], [failedSource]: [selected] },
	});
	mocks.trashProjects.mockResolvedValue({ deleted: [selected], errors: [] });
	mocks.protectedSources.mockResolvedValue(new Set([protectedSource]));
	mocks.removableSources.mockReturnValue({ removable: [failedSource], kept: [protectedSource] });
	mocks.trashSources.mockResolvedValue({ deleted: [], errors: ["Could not trash recording"] });
	const result = await handlers.get("trash-project-files")!(event, [selected], {
		includeSources: true,
	});
	expect(result).toMatchObject({
		success: false,
		deleted: [selected],
		sourcesDeleted: [],
		sourcesKept: ["/video/already-protected.mp4", protectedSource, failedSource],
	});
	expect(mocks.trashSources).toHaveBeenCalledExactlyOnceWith([failedSource]);
});

it("restores a retained external save path only for the editor blocked from reloading", async () => {
	const external = path.resolve("/external/Retained.recordly");
	const frame = {} as Electron.WebFrameMain;
	setCurrentProjectPath(null);
	retainEditorSavePath(frame, external);
	const save = handlers.get("save-project-file")!;
	expect(await save({ senderFrame: {} }, project, "Retained", external)).toMatchObject({
		success: false,
	});
	expect(await save({ senderFrame: frame }, project, "Retained", external)).toMatchObject({
		success: true,
	});
	expect(currentProjectPath).toBe(external);
	expect(await save({ senderFrame: {} }, project, "Retained", external)).toMatchObject({
		success: false,
	});
	expect(
		await handlers.get("save-project-file-named")!(
			{ senderFrame: {} },
			project,
			"Other",
			null,
			"rename",
		),
	).toMatchObject({ success: false });
	// Native recording finalization can clear the global path after an autosave.
	setCurrentProjectPath(null);
	expect(await save({ senderFrame: frame }, project, "Retained", external)).toMatchObject({
		success: true,
	});
	setCurrentProjectPath(projectBPath);
	setCurrentProjectPath(null);
	expect(await save({ senderFrame: frame }, project, "Retained", external)).toMatchObject({
		success: false,
	});
});

it("completes a rename across a supplemental webcam update for the same video", async () => {
	setCurrentVideoPath(project.videoPath);
	const writing = deferred<void>();
	mocks.write.mockReturnValueOnce(writing.promise);
	const saving = handlers.get("save-project-file-named")!(
		event,
		project,
		"Saved",
		null,
		"rename",
	);
	await vi.waitFor(() => expect(mocks.write).toHaveBeenCalled());
	setCurrentRecordingSession({ videoPath: project.videoPath, webcamPath: "/new.webm" }, true);
	writing.resolve();
	expect(await saving).toMatchObject({ success: true });
	expect(currentProjectPath).toBe(savedProjectPath);
	expect(mocks.unlink).toHaveBeenCalledWith(projectAPath);
});

it.each([
	"unchanged",
	"supplemental",
	"switch",
	"locked",
])("releases only the confirmed deleted session (%s)", async (mode) => {
	const take = path.resolve("/recordings/recording-1.mp4");
	setCurrentVideoPath(take);
	setCurrentRecordingSession({ videoPath: take });
	mocks.prepareDeletion.mockImplementationOnce(async (_, deps) => {
		expect(deps.activeSources()).toEqual([]);
		expect(currentVideoPath).toBe(take);
		return { preservedSources: [], sourceOwners: { [take]: [projectAPath] } };
	});
	mocks.trashProjects.mockResolvedValueOnce({ deleted: [projectAPath], errors: [] });
	mocks.protectedSources.mockResolvedValueOnce(new Set());
	const webcam = path.resolve("/recordings/recording-1.webcam.mp4");
	const other = path.resolve("/recordings/recording-2.mp4");
	mocks.removableSources.mockReturnValueOnce({ removable: [webcam, take], kept: [] });
	mocks.trashSources.mockImplementationOnce(async () => {
		if (mode === "supplemental")
			setCurrentRecordingSession({ videoPath: take, webcamPath: webcam }, true);
		if (mode === "switch") {
			setCurrentVideoPath(other);
			setCurrentRecordingSession({ videoPath: other });
		}
		return mode === "locked"
			? { deleted: [], errors: ["locked"] }
			: { deleted: [take], errors: [] };
	});
	if (mode !== "locked")
		mocks.trashSources.mockResolvedValueOnce({ deleted: [webcam], errors: [] });
	const result = await handlers.get("trash-project-files")!(event, [projectAPath], {
		includeSources: true,
		requiredSource: take,
	});
	expect(mocks.trashSources).toHaveBeenNthCalledWith(1, [take], take, expect.any(Function));
	if (mode === "locked") {
		expect(mocks.trashSources).toHaveBeenCalledOnce();
		expect(result.sourcesKept).toContain(webcam);
		expect(currentVideoPath).toBe(take);
		expect(currentRecordingSession?.videoPath).toBe(take);
	} else {
		expect(result.sourcesDeleted).toEqual([take, webcam]);
		expect(currentVideoPath).toBe(mode === "switch" ? other : null);
		expect(currentRecordingSession).toEqual(mode === "switch" ? { videoPath: other } : null);
	}
});

it("withholds discard until the recording HUD finishes its background writes", async () => {
	const take = path.resolve("/recordings/recording-1.mp4");
	const sender = new EventEmitter();
	const pending = vi
		.mocked(ipcMain.on)
		.mock.calls.find(([channel]) => channel === "recording-sidecars-pending")![1];
	const owner = { sender } as unknown as Electron.IpcMainEvent;
	pending(owner, take, true);
	setCurrentVideoPath(take);
	setCurrentRecordingSession({ videoPath: take });
	const available = vi.fn();
	const resolution = Promise.resolve(handlers.get("resolve-recording-take")!(event, take)).then(
		available,
	);
	const result = await handlers.get("trash-project-files")!(event, [projectAPath], {
		includeSources: true,
		requiredSource: take,
	});
	expect(result.success).toBe(false);
	expect(mocks.prepareDeletion).not.toHaveBeenCalled();
	expect(available).not.toHaveBeenCalled();
	pending(owner, take, false);
	await resolution;
	expect(available).toHaveBeenCalledWith(take);
	expect(sender.listenerCount("destroyed")).toBe(0);
});

it.each([
	"render-process-gone",
	"did-navigate",
	"destroyed",
])("releases pending recording checks on %s", async (signal) => {
	const take = path.resolve(`/recordings/recording-${signal}.mp4`);
	const sender = new EventEmitter();
	const pending = vi
		.mocked(ipcMain.on)
		.mock.calls.find(([channel]) => channel === "recording-sidecars-pending")![1];
	pending({ sender } as unknown as Electron.IpcMainEvent, take, true);
	const waiting = handlers.get("resolve-recording-take")!(event, take);
	sender.emit(signal);
	await expect(waiting).resolves.toBeNull();
	await expect(handlers.get("resolve-recording-take")!(event, take)).resolves.toBeNull();
	expect(sender.eventNames()).toEqual([]);
});
