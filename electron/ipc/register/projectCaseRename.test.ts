import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Handler = (event: object, ...args: unknown[]) => Promise<Record<string, unknown>>;

const nativePlatform = process.platform;
const event = {};
let root: string;
let handlers: Map<string, Handler>;

beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "recordly-case-")));
	handlers = new Map();
	vi.resetModules();
	vi.doMock("electron", () => ({
		app: {
			isPackaged: false,
			getAppPath: () => root,
			getPath: (name: string) => path.join(root, name),
			setPath: () => undefined,
		},
		ipcMain: {
			handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
			on: () => undefined,
		},
		BrowserWindow: {},
		dialog: {},
		shell: {},
	}));
	vi.doMock("../../trustedRenderer", () => ({ isTrustedRenderer: () => true }));
});

afterEach(async () => {
	vi.restoreAllMocks();
	Object.defineProperty(process, "platform", { value: nativePlatform });
	vi.doUnmock("electron");
	vi.doUnmock("../../trustedRenderer");
	vi.resetModules();
	await fs.rm(root, { recursive: true, force: true });
});

/** Give Linux the case-insensitive lookups that Windows and macOS have natively. */
function ignoreCase() {
	if (nativePlatform !== "linux") return;
	const { copyFile, link, readdir, rename, rm } = fs;
	const onDisk = async (file: string) => {
		const relative = path.relative(root, file);
		if (!relative || relative.startsWith("..")) return file;
		let current = root;
		for (const part of relative.split(path.sep)) {
			const names = await readdir(current).catch(() => [] as string[]);
			const match = names.find((name) => name.toLowerCase() === part.toLowerCase());
			current = path.join(current, match ?? part);
		}
		return current;
	};
	const methods = ["access", "lstat", "open", "opendir", "readFile", "realpath", "rm"] as const;
	for (const name of [...methods, "stat", "unlink", "utimes", "writeFile"] as const) {
		const original = fs[name] as (...args: unknown[]) => Promise<unknown>;
		vi.spyOn(fs, name).mockImplementation((async (file: string, ...args: unknown[]) =>
			original(await onDisk(file), ...args)) as never);
	}
	vi.spyOn(fs, "link").mockImplementation(async (from, to) =>
		link(await onDisk(String(from)), await onDisk(String(to))),
	);
	vi.spyOn(fs, "copyFile").mockImplementation(async (from, to, mode) =>
		copyFile(await onDisk(String(from)), await onDisk(String(to)), mode),
	);
	vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
		const source = await onDisk(String(from));
		const replaced = await onDisk(String(to));
		// Renaming always leaves the requested spelling behind.
		await rename(source, String(to));
		if (replaced !== source && replaced !== to) await rm(replaced, { force: true });
	});
}

/** A case-sensitive folder on Windows, where recovery keys are still case-folded. */
function caseSensitiveWindowsFolder(directory: string) {
	if (nativePlatform === "win32")
		execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", directory, "enable"]);
	else Object.defineProperty(process, "platform", { value: "win32" });
}

async function openDemoProject(prepareFolder?: (directory: string) => void) {
	const { registerProjectHandlers } = await import("./project");
	const manager = await import("../project/manager");
	const { getProjectBackupPath, writeProjectFileAtomically } = await import(
		"../project/atomicSave"
	);
	const { checkpointScopePath } = await import("../../agentCheckpointScope");
	const { setCurrentProjectPath } = await import("../state");
	registerProjectHandlers();
	const directory = await manager.getProjectsDir();
	prepareFolder?.(directory);
	const source = path.join(directory, "demo.recordly");
	const target = path.join(directory, "Demo.recordly");
	const project = {
		version: 1,
		projectId: "demo-id",
		videoPath: path.join(root, "video.mp4"),
		editor: {},
	};
	await writeProjectFileAtomically(source, JSON.stringify({ ...project, projectId: "older" }));
	await writeProjectFileAtomically(source, JSON.stringify(project));
	const checkpoint = "11111111-1111-1111-1111-111111111111";
	await fs.writeFile(await checkpointScopePath(source), checkpoint);
	const png = Buffer.alloc(45);
	Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
	png.write("IHDR", 12);
	png.writeUInt32BE(640, 16);
	png.writeUInt32BE(480, 20);
	const thumbnail = `data:image/png;base64,${png.toString("base64")}`;
	await manager.saveProjectThumbnail(source, thumbnail);
	await manager.rememberRecentProject(source);
	setCurrentProjectPath(source);

	return {
		source,
		target,
		rename: (flow: string) =>
			flow === "Library"
				? handlers.get("rename-library-project")!(event, source, "Demo")
				: handlers.get("save-project-file-named")!(
						event,
						project,
						"Demo",
						thumbnail,
						"rename",
					),
		projectFiles: async () =>
			(await fs.readdir(directory)).filter((name) => name.endsWith(".recordly")).sort(),
		library: async () =>
			(await manager.listProjectLibraryEntries()).entries.map((entry) => ({
				name: entry.name,
				isCurrent: entry.isCurrent,
				hasThumbnail: entry.thumbnailPath !== null,
			})),
		projectId: async (file: string) => JSON.parse(await fs.readFile(file, "utf8")).projectId,
		backup: async (file: string) =>
			fs.readFile(await getProjectBackupPath(file), "utf8").catch(() => null),
		checkpoint: async (file: string) =>
			fs.readFile(await checkpointScopePath(file), "utf8").catch(() => null),
		expectedCheckpoint: checkpoint,
	};
}

it.each([
	["Library", "case-insensitive"],
	["editor", "case-insensitive"],
	["Library", "case-sensitive Windows"],
	["editor", "case-sensitive Windows"],
])("changes only the capitalization of a project name from the %s in a %s folder", async (flow, folder) => {
	const insensitive = folder === "case-insensitive";
	if (insensitive) ignoreCase();
	const demo = await openDemoProject(insensitive ? undefined : caseSensitiveWindowsFolder);

	expect(await demo.rename(flow)).toMatchObject({ success: true, path: demo.target });

	expect(await demo.projectFiles()).toEqual(["Demo.recordly"]);
	expect(await demo.projectId(demo.target)).toBe("demo-id");
	expect(await demo.library()).toEqual([{ name: "Demo", isCurrent: true, hasThumbnail: true }]);
	expect(await demo.backup(demo.target)).toMatch(/"projectId":"(older|demo-id)"/);
	expect(await demo.checkpoint(demo.target)).toBe(demo.expectedCheckpoint);
});

it.for([
	["Library", "native"],
	["editor", "native"],
	["Library", "Windows"],
	["editor", "Windows"],
])("keeps a different project whose name differs only by capitalization (%s, %s keys)", async ([
	flow,
	keys,
], context) => {
	if (keys === "native" && nativePlatform !== "linux") return context.skip();
	const demo = await openDemoProject(keys === "Windows" ? caseSensitiveWindowsFolder : undefined);
	await fs.writeFile(demo.target, JSON.stringify({ projectId: "other-id" }), { flag: "wx" });

	expect(await demo.rename(flow)).toMatchObject({ success: false });

	expect(await demo.projectFiles()).toEqual(["Demo.recordly", "demo.recordly"]);
	expect(await demo.projectId(demo.source)).toBe("demo-id");
	expect(await demo.projectId(demo.target)).toBe("other-id");
	expect(await demo.backup(demo.source)).toContain("older");
	expect(await demo.checkpoint(demo.source)).toBe(demo.expectedCheckpoint);
});
