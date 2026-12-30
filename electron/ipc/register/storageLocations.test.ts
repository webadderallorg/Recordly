import path from "node:path";
import { dialog, ipcMain, shell } from "electron";
import { beforeEach, expect, it, vi } from "vitest";
import { persistRecordingsDirectorySetting } from "../project/manager";
import { registerStorageLocationHandlers } from "./storageLocations";

vi.mock("electron", () => ({
	app: { getPath: () => "/library", getAppPath: () => "/app" },
	BrowserWindow: { fromWebContents: () => null },
	ipcMain: { handle: vi.fn() },
	dialog: { showOpenDialog: vi.fn() },
	shell: { openPath: vi.fn(async () => "") },
}));
vi.mock("node:fs/promises", () => ({ default: { mkdir: vi.fn(), access: vi.fn() } }));
vi.mock("../../appPaths", () => ({ RECORDINGS_DIR: "/library" }));
vi.mock("../constants", () => ({ PROJECTS_DIRECTORY_NAME: "Projects" }));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: () => true }));
vi.mock("../project/manager", () => ({
	getProjectsDir: async () => "/library/Projects",
	persistRecordingsDirectorySetting: vi.fn(),
}));
vi.mock("../utils", () => ({ getRecordingsDir: async () => "/library" }));
vi.mock("../../storageLocations", () => ({
	STORAGE_LOCATION_KEYS: ["temp", "exports", "captionModels", "cache"],
	assertWritableDirectory: vi.fn(),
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
	expect(shell.openPath).toHaveBeenCalledWith("/library/Projects");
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
