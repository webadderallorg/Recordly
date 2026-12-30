import fs from "node:fs/promises";
import path from "node:path";
import { dialog, ipcMain, shell } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { updateStorageLocations } from "../../storageLocations";
import { persistRecordingsDirectorySetting } from "../project/manager";
import { registerStorageLocationHandlers } from "./storageLocations";

vi.mock("electron", () => ({
	app: { getPath: () => "/library", getAppPath: () => "/app" },
	BrowserWindow: { fromWebContents: () => null },
	ipcMain: { handle: vi.fn() },
	dialog: { showOpenDialog: vi.fn() },
	shell: { openPath: vi.fn(async () => "") },
}));
vi.mock("node:fs/promises", () => ({ default: { mkdir: vi.fn(), realpath: vi.fn() } }));
vi.mock("../../appPaths", () => ({ RECORDINGS_DIR: "/library" }));
vi.mock("../constants", () => ({ PROJECTS_DIRECTORY_NAME: "Projects" }));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: () => true }));
let recordingsDir = "/library";
vi.mock("../project/manager", () => ({
	persistRecordingsDirectorySetting: vi.fn(async (dir: string) => {
		recordingsDir = dir;
	}),
}));
vi.mock("../utils", () => ({
	getRecordingsDirPath: async () => recordingsDir,
	getDirectoryForDialog: async () => undefined,
}));
vi.mock("../../storageLocations", () => ({
	STORAGE_LOCATION_KEYS: ["temp", "exports", "captionModels", "cache"],
	assertWritableDirectory: vi.fn(),
	updateStorageLocations: vi.fn(async () => ({ warnings: [] })),
	describeStorageLocations: () =>
		Object.fromEntries(
			["temp", "exports", "captionModels", "cache"].map((key) => [
				key,
				{ value: "/library/" + key, configured: false },
			]),
		),
}));

beforeEach(() => {
	vi.clearAllMocks();
	recordingsDir = "/library";
	registerStorageLocationHandlers();
});

function run(action: string, id: string) {
	const handler = vi
		.mocked(ipcMain.handle)
		.mock.calls.find(([name]) => name === "storage-locations:" + action)![1];
	return handler({ sender: {} } as Electron.IpcMainInvokeEvent, id);
}

it("leaves the displayed folders intact when cancelling a selection or opening a folder", async () => {
	vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
	const current = await run("get", "projects");
	expect(await run("choose", "projects")).toEqual({ ...current, canceled: true });
	expect(await run("open", "projects")).toEqual(current);
	expect(shell.openPath).toHaveBeenCalledWith(path.join("/library", "Projects"));
	expect(persistRecordingsDirectorySetting).not.toHaveBeenCalled();
});

it("never redirects a selected project folder to its sibling", async () => {
	vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
		canceled: false,
		filePaths: ["/work/Client"],
	});
	expect(await run("choose", "projects")).toMatchObject({
		success: false,
		error: expect.stringContaining("Projects"),
	});
	expect(persistRecordingsDirectorySetting).not.toHaveBeenCalled();
	vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
		canceled: false,
		filePaths: ["/work/Projects"],
	});
	expect(await run("choose", "projects")).toMatchObject({
		success: true,
		path: path.resolve("/work/Projects"),
	});
	expect(persistRecordingsDirectorySetting).toHaveBeenCalledExactlyOnceWith(
		path.resolve("/work"),
	);
});

it("offers a replacement even if the old recordings directory is offline", async () => {
	vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
		canceled: false,
		filePaths: ["/new"],
	});
	expect(await run("get", "recordings")).toMatchObject({ success: true });
	expect(await run("choose", "recordings")).toMatchObject({ success: true });
	expect(fs.mkdir).not.toHaveBeenCalled();
	expect(dialog.showOpenDialog).toHaveBeenCalledWith(
		expect.objectContaining({ defaultPath: undefined }),
	);
	expect(persistRecordingsDirectorySetting).toHaveBeenCalledWith(path.resolve("/new"));
});

it("pins the storage folder target when choosing an alias", async () => {
	vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
		canceled: false,
		filePaths: ["/shortcut"],
	});
	vi.mocked(fs.realpath).mockResolvedValueOnce(path.resolve("/volume/out"));
	expect(await run("choose", "exports")).toMatchObject({ success: true });
	expect(updateStorageLocations).toHaveBeenCalledWith({ exports: path.resolve("/volume/out") });
});
