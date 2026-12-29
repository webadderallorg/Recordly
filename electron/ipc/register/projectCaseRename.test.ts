import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, type TestContext, vi } from "vitest";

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
	if (nativePlatform === "win32") {
		try {
			execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", directory, "enable"]);
		} catch {
			// This can need administrator rights. openCaseSensitiveDemo skips unchanged folders.
		}
	} else Object.defineProperty(process, "platform", { value: "win32" });
}

async function openDemoProject(prepareFolder?: (directory: string) => void) {
	const { registerProjectHandlers } = await import("./project");
	const manager = await import("../project/manager");
	const { getProjectBackupPath, getProjectBackupPaths, writeProjectFileAtomically } =
		await import("../project/atomicSave");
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
	const readBackup = (file: string) => fs.readFile(file, "utf8").catch(() => null);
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
		backup: async (file: string) => readBackup(await getProjectBackupPath(file)),
		/** Every backup recovery would try for this name, in order. */
		backups: async (file: string) =>
			(await Promise.all((await getProjectBackupPaths(file)).map(readBackup))).filter(
				(contents) => contents !== null,
			),
		removeManagedBackup: async () => fs.rm(await getProjectBackupPath(source)),
		/** Copy the managed backup to where older versions kept it for this exact spelling. */
		copyBackupToOlderPath: async (file: string) => {
			const [managed, older] = await getProjectBackupPaths(file);
			await fs.copyFile(managed, older, fs.constants.COPYFILE_EXCL);
			return { managed, older };
		},
		/** Replace the managed thumbnail with the sidecar older versions wrote. */
		useLegacyThumbnail: async () =>
			fs.rename(await manager.getProjectThumbnailPath(source), `${source}.preview.png`),
		filesNamed: async (name: string) =>
			(await fs.readdir(directory)).filter((file) => file.startsWith(name)).sort(),
		checkpoint: async (file: string) =>
			fs.readFile(await checkpointScopePath(file), "utf8").catch(() => null),
		expectedCheckpoint: checkpoint,
	};
}

/** macOS volumes usually ignore case, and naming the platform "win32" cannot change that. */
async function openCaseSensitiveDemo(context: TestContext) {
	const demo = await openDemoProject(caseSensitiveWindowsFolder);
	const ignoresCase = await fs.access(demo.target).then(
		() => true,
		() => false,
	);
	if (ignoresCase) context.skip("The folder is not case-sensitive");
	return demo;
}

it.for([
	["Library", "case-insensitive"],
	["editor", "case-insensitive"],
	["Library", "case-sensitive Windows"],
	["editor", "case-sensitive Windows"],
])("changes only the capitalization of a project name from the %s in a %s folder", async ([
	flow,
	folder,
], context) => {
	const insensitive = folder === "case-insensitive";
	if (insensitive) ignoreCase();
	const demo = insensitive ? await openDemoProject() : await openCaseSensitiveDemo(context);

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
	const demo =
		keys === "Windows" ? await openCaseSensitiveDemo(context) : await openDemoProject();
	await fs.writeFile(demo.target, JSON.stringify({ projectId: "other-id" }), { flag: "wx" });

	expect(await demo.rename(flow)).toMatchObject({ success: false });

	expect(await demo.projectFiles()).toEqual(["Demo.recordly", "demo.recordly"]);
	expect(await demo.projectId(demo.source)).toBe("demo-id");
	expect(await demo.projectId(demo.target)).toBe("other-id");
	expect(await demo.backup(demo.source)).toContain("older");
	expect(await demo.checkpoint(demo.source)).toBe(demo.expectedCheckpoint);
});

it("refuses a Library rename whose backups conflict in a case-sensitive Windows folder", async (context) => {
	const demo = await openCaseSensitiveDemo(context);
	await fs.writeFile(`${demo.source}.bak`, "legacy generation");

	expect(await demo.rename("Library")).toMatchObject({
		success: false,
		error: expect.stringContaining("conflict"),
	});

	expect(await demo.projectFiles()).toEqual(["demo.recordly"]);
	expect(await demo.projectId(demo.source)).toBe("demo-id");
	expect(await demo.backups(demo.source)).toEqual([
		expect.stringContaining("older"),
		"legacy generation",
	]);
	expect(await demo.checkpoint(demo.source)).toBe(demo.expectedCheckpoint);
});

it.for([
	"Library",
	"editor",
])("keeps an old-spelling backup and thumbnail after a rename from the %s in a case-sensitive Windows folder", async (flow, context) => {
	const demo = await openCaseSensitiveDemo(context);
	await demo.removeManagedBackup();
	await fs.writeFile(`${demo.source}.bak`, "legacy generation");
	await demo.useLegacyThumbnail();

	expect(await demo.rename(flow)).toMatchObject({ success: true, path: demo.target });

	expect(await demo.filesNamed("demo.")).toEqual([]);
	expect(await demo.backups(demo.target)).toEqual(["legacy generation"]);
	expect(await demo.checkpoint(demo.target)).toBe(demo.expectedCheckpoint);
	expect(await demo.library()).toEqual([{ name: "Demo", isCurrent: true, hasThumbnail: true }]);
});

it("keeps both backups after an editor rename in a case-sensitive Windows folder", async (context) => {
	const demo = await openCaseSensitiveDemo(context);
	await fs.writeFile(`${demo.source}.bak`, "legacy generation");

	expect(await demo.rename("editor")).toMatchObject({ success: true });

	expect(await demo.filesNamed("demo.")).toEqual([]);
	expect(await demo.backups(demo.target)).toEqual([
		expect.stringContaining("older"),
		"legacy generation",
	]);
});

it("refuses an editor rename that would replace another backup in a case-sensitive Windows folder", async (context) => {
	const demo = await openCaseSensitiveDemo(context);
	await fs.writeFile(`${demo.source}.bak`, "legacy generation");
	await fs.writeFile(`${demo.target}.bak`, "deleted project");

	expect(await demo.rename("editor")).toMatchObject({
		success: false,
		message: expect.stringContaining("conflict"),
	});

	expect(await demo.projectFiles()).toEqual(["demo.recordly"]);
	expect(await fs.readFile(`${demo.source}.bak`, "utf8")).toBe("legacy generation");
	expect(await fs.readFile(`${demo.target}.bak`, "utf8")).toBe("deleted project");
});

it.each([
	"Library",
	"editor",
])("keeps an old-spelling backup and thumbnail after a rename from the %s in a case-insensitive folder", async (flow) => {
	ignoreCase();
	const demo = await openDemoProject();
	await demo.removeManagedBackup();
	await fs.writeFile(`${demo.source}.bak`, "legacy generation");
	await demo.useLegacyThumbnail();

	expect(await demo.rename(flow)).toMatchObject({ success: true, path: demo.target });

	expect(await demo.backups(demo.target)).not.toEqual([]);
	await expect(fs.access(`${demo.target}.preview.png`)).resolves.toBeUndefined();
	expect(await demo.library()).toEqual([{ name: "Demo", isCurrent: true, hasThumbnail: true }]);
});

it.each([
	["moves", "missing"],
	["refuses to replace", "different"],
])("%s an older hashed backup when the shared one is %s in a case-insensitive folder", async (_, shared) => {
	ignoreCase();
	// Windows never gave each capitalization its own backup path.
	if (nativePlatform === "win32") Object.defineProperty(process, "platform", { value: "darwin" });
	const demo = await openDemoProject();
	expect(await demo.rename("Library")).toMatchObject({ success: true });
	const { managed, older } = await demo.copyBackupToOlderPath(demo.target);
	if (shared === "missing") await fs.rm(managed);
	else await fs.writeFile(managed, "newer generation");
	const renamed = path.join(path.dirname(demo.target), "DEMO.recordly");

	const result = await handlers.get("rename-library-project")!(event, demo.target, "DEMO");

	if (shared === "missing") {
		expect(result).toMatchObject({ success: true, path: renamed });
		expect(await demo.backups(renamed)).toEqual([expect.stringContaining("older")]);
		await expect(fs.access(older)).rejects.toMatchObject({ code: "ENOENT" });
	} else {
		expect(result).toMatchObject({
			success: false,
			error: expect.stringContaining("conflict"),
		});
		expect(await demo.projectFiles()).toEqual(["Demo.recordly"]);
		expect(await demo.backups(demo.target)).toEqual([
			"newer generation",
			expect.stringContaining("older"),
		]);
	}
});

it.for([
	["case-insensitive", false],
	["case-sensitive Windows", true],
] as const)("cleans up an old-spelling file only when it is a different file (%s folder)", async ([
	folder,
	removable,
], context) => {
	const insensitive = folder === "case-insensitive";
	if (insensitive) ignoreCase();
	const demo = insensitive ? await openDemoProject() : await openCaseSensitiveDemo(context);
	const { filesOnlyUnder } = await import("../project/renameLibraryProject");
	const previous = `${demo.source}.bak`;
	const next = `${demo.target}.bak`;
	await fs.writeFile(previous, "old spelling");
	await fs.writeFile(next, "new spelling");

	expect(await filesOnlyUnder([previous], [next])).toEqual(removable ? [previous] : []);
	expect(await filesOnlyUnder([previous], [previous])).toEqual([]);
});
