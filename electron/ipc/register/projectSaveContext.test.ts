import path from "node:path";
import { ipcMain } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import {
	currentProjectPath,
	retainEditorSavePath,
	setCurrentProjectPath,
	setCurrentRecordingSession,
	setCurrentVideoPath,
} from "../state";

const mocks = vi.hoisted(() => ({
	getProjectsDir: vi.fn(),
	prepareDeletion: vi.fn(),
	protectedSources: vi.fn(),
	removableSources: vi.fn(),
	trashProjects: vi.fn(),
	trashSources: vi.fn(),
	write: vi.fn(),
	thumbnail: vi.fn(),
	recent: vi.fn(),
	saveRecent: vi.fn(),
	unlink: vi.fn(),
	rm: vi.fn(),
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
	link: vi.fn().mockRejectedValue({ code: "ENOENT" }),
	default: {
		stat: mocks.stat,
		readFile: mocks.readFile,
		realpath: vi.fn(async (value: string) => value),
		unlink: mocks.unlink,
		rm: mocks.rm,
	},
}));
vi.mock("../project/atomicSave", () => ({
	queueProjectWrite: (_path: string, work: () => Promise<unknown>) => work(),
	writeProjectFileAtomically: mocks.write,
	getProjectBackupPath: (value: string) => `${value}.backup`,
	getProjectBackupPaths: (value: string) => [`${value}.backup`, `${value}.bak`],
}));
vi.mock("../project/createUntitledProject", () => ({ createUntitledProject: mocks.create }));
vi.mock("../project/manager", () => ({
	getProjectsDir: mocks.getProjectsDir,
	listProjectLibraryEntries: async () => ({ entries: [] }),
	isTrustedProjectPath: (value: unknown) => value === currentProjectPath,
	isPathInsideDirectory: (value: string) => value.startsWith(projectsDirectory + path.sep),
	saveProjectThumbnail: mocks.thumbnail,
	rememberRecentProject: mocks.recent,
	getProjectThumbnailPath: (value: string) => `${value}.png`,
	getProjectThumbnailPaths: (value: string) => [`${value}.png`],
	loadRecentProjectPaths: async () => [projectAPath, projectBPath],
	saveRecentProjectPaths: mocks.saveRecent,
}));
vi.mock("../project/libraryDeletion", () => ({
	prepareLibraryDeletion: mocks.prepareDeletion,
	protectedLibrarySources: mocks.protectedSources,
	removableLibrarySources: mocks.removableSources,
	recordingUsesSources: vi.fn(),
}));
vi.mock("../project/trashProjects", () => ({ trashLibraryProjects: mocks.trashProjects }));
vi.mock("../recording/library", () => ({
	listRecordings: vi.fn(),
	setRecordingsRemoved: vi.fn(),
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
	mocks.stat.mockReset().mockRejectedValue({ code: "ENOENT" });
	mocks.readFile.mockReset();
	mocks.unlink.mockResolvedValue(undefined);
	mocks.rm.mockResolvedValue(undefined);
	mocks.getProjectsDir.mockReset().mockResolvedValue(projectsDirectory);
	mocks.write.mockReset().mockResolvedValue(undefined);
	mocks.thumbnail.mockReset().mockResolvedValue(undefined);
	mocks.recent.mockReset().mockResolvedValue(undefined);
	mocks.create.mockReset().mockResolvedValue(path.resolve("/projects/Untitled Project.recordly"));
	mocks.saveDialog.mockReset().mockResolvedValue({ filePath: savedProjectPath });
	setCurrentProjectPath(projectAPath);
	setCurrentVideoPath(project.videoPath);
	registerProjectHandlers();
	handlers = new Map(vi.mocked(ipcMain.handle).mock.calls);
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
