import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const userDataPath = path.join(os.tmpdir(), `recordly-storage-${process.pid}`);
const systemPaths: Record<string, string> = {
	temp: path.join(os.tmpdir(), "recordly-system-temp"),
	downloads: path.join(os.tmpdir(), "recordly-system-downloads"),
};

// `vi.hoisted` keeps the mocked module in place before the import graph runs.
const mocked = vi.hoisted(() => ({ userDataPath: "", systemTemp: "", downloads: "" }));

vi.mock("electron", () => ({
	app: {
		getPath: (name: string) => {
			if (name === "userData") return mocked.userDataPath;
			if (name === "temp") return mocked.systemTemp;
			if (name === "downloads") return mocked.downloads;
			return path.join(mocked.userDataPath, name);
		},
	},
}));

mocked.userDataPath = userDataPath;
mocked.systemTemp = systemPaths.temp;
mocked.downloads = systemPaths.downloads;

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => fs.rm(directory, { recursive: true, force: true })),
	);
});

async function freshModule() {
	vi.resetModules();
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-storage-locations-"));
	temporaryDirectories.push(directory);
	mocked.userDataPath = directory;
	mocked.systemTemp = path.join(directory, "system-temp");
	mocked.downloads = path.join(directory, "system-downloads");
	return import("./storageLocations");
}

describe("storage locations", () => {
	it("falls back to the OS locations Recordly used before this setting", async () => {
		const storage = await freshModule();
		const folders = storage.describeStorageLocations();
		expect(folders.exports.value).toBe(mocked.downloads);
		expect(folders.temp.value).toBe(mocked.systemTemp);
		expect(folders.captionModels.value).toBe(path.join(mocked.userDataPath, "captions"));
		expect(folders.cache.value).toBe(mocked.userDataPath);
		for (const value of Object.values(folders)) expect(value.configured).toBe(false);
	});

	it("persists a chosen folder and reads it back on a later load", async () => {
		const storage = await freshModule();
		const target = path.join(mocked.userDataPath, "custom", "exports");
		const result = await storage.updateStorageLocations({ exports: target });

		expect(result.warnings).toEqual([]);
		expect(result.values.exports).toMatchObject({
			value: path.resolve(target),
			configured: true,
		});

		// A new module instance (next app launch) must see the stored value.
		vi.resetModules();
		const reloaded = await import("./storageLocations");
		expect(reloaded.getStorageLocation("exports")).toBe(path.resolve(target));
	});

	it("reports a folder it cannot create and keeps the previous value", async () => {
		const storage = await freshModule();
		const good = path.join(mocked.userDataPath, "good-temp");
		await storage.updateStorageLocations({ temp: good });

		// A file in the parent path makes creating the child directory impossible.
		const blocker = path.join(mocked.userDataPath, "blocker");
		await fs.writeFile(blocker, "not-a-directory");
		const result = await storage.updateStorageLocations({
			temp: path.join(blocker, "nested"),
		});

		expect(result.warnings).toHaveLength(1);
		expect(result.values.temp.value).toBe(path.resolve(good));
	});

	it("clears a single key and every key without touching the others", async () => {
		const storage = await freshModule();
		await storage.updateStorageLocations({
			exports: path.join(mocked.userDataPath, "out"),
			temp: path.join(mocked.userDataPath, "scratch"),
		});

		const single = await storage.updateStorageLocations({ exports: null });
		expect(single.values.exports.configured).toBe(false);
		expect(single.values.temp.configured).toBe(true);

		const reset = await storage.resetStorageLocations();
		expect(Object.values(reset.values).every((value) => !value.configured)).toBe(true);
	});

	it("exposes configured folders so local reads stay allowlisted", async () => {
		const storage = await freshModule();
		const target = path.join(mocked.userDataPath, "media");
		await storage.updateStorageLocations({ exports: target });
		expect(storage.getConfiguredStorageLocations()).toContain(path.resolve(target));
	});
});

it.skipIf(process.platform === "win32")(
	"preserves trailing whitespace in a chosen path",
	async () => {
		const storage = await freshModule();
		const folder = path.join(mocked.userDataPath, "Exports ");
		await storage.updateStorageLocations({ exports: folder });
		vi.resetModules();
		expect((await import("./storageLocations")).getExportsDir()).toBe(folder);
	},
);

it("rejects invalid defaults on single and full resets without losing the configured folder", async () => {
	const storage = await freshModule();
	const temp = path.join(mocked.userDataPath, "scratch");
	await storage.updateStorageLocations({ temp, exports: temp });
	await fs.writeFile(mocked.systemTemp, "blocker");
	const single = await storage.updateStorageLocations({ temp: null });
	expect(single.warnings).toHaveLength(1);
	expect(single.values.temp.value).toBe(temp);
	const all = await storage.resetStorageLocations();
	expect(all.warnings).toHaveLength(1);
	expect(all.values.temp.value).toBe(temp);
	expect(all.values.exports.configured).toBe(false);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"rejects a directory that cannot be searched",
	async () => {
		const storage = await freshModule();
		const temp = path.join(mocked.userDataPath, "scratch");
		await fs.mkdir(temp, { mode: 0o600 });
		try {
			const result = await storage.updateStorageLocations({ temp });
			expect(result.warnings).toHaveLength(1);
			expect(result.values.temp.configured).toBe(false);
		} finally {
			await fs.chmod(temp, 0o700);
		}
	},
);

it("merges simultaneous saves from instances with stale settings", async () => {
	const first = await freshModule();
	first.loadStorageLocations();
	vi.resetModules();
	const second = await import("./storageLocations");
	second.loadStorageLocations();
	const out = path.join(mocked.userDataPath, "out");
	const cache = path.join(mocked.userDataPath, "cache");
	await Promise.all([
		first.updateStorageLocations({ exports: out }),
		second.updateStorageLocations({ cache }),
	]);
	vi.resetModules();
	const reloaded = await import("./storageLocations");
	expect(reloaded.getExportsDir()).toBe(out);
	expect(reloaded.getCacheDir()).toBe(cache);
});

it("keeps caption model paths stable until the last download finishes", async () => {
	const storage = await freshModule();
	const models = path.join(mocked.userDataPath, "models");
	await storage.updateStorageLocations({ captionModels: models });
	const gate = Promise.withResolvers<void>();
	const download = storage.withCaptionModelDownload(() => gate.promise);
	await storage.withCaptionModelDownload(async () => undefined);
	const blocked = await storage.updateStorageLocations({ captionModels: null });
	expect(blocked.warnings).toHaveLength(1);
	expect(storage.getCaptionModelsDir()).toBe(models);
	gate.resolve();
	await download;
	expect((await storage.updateStorageLocations({ captionModels: null })).warnings).toEqual([]);
	expect(storage.getCaptionModelsDir()).toBe(path.join(mocked.userDataPath, "captions"));
});

it("keeps installs on the latest shared root while other instances save unrelated settings", async () => {
	const first = await freshModule();
	first.loadStorageLocations();
	vi.resetModules();
	const other = await import("./storageLocations");
	const models = path.join(mocked.userDataPath, "models");
	const exports = path.join(mocked.userDataPath, "exports");
	await other.updateStorageLocations({ captionModels: models });
	await first.withCaptionModelDownload(async () => {
		expect(first.getConfiguredCaptionModelsDir()).toBe(models);
		const blocked = await other.updateStorageLocations({ captionModels: null, exports });
		expect(blocked.warnings).toHaveLength(1);
		expect(blocked.values.captionModels.value).toBe(models);
		expect(blocked.values.exports.value).toBe(exports);
		await first.updateStorageLocations({ cache: exports });
		expect(first.getConfiguredCaptionModelsDir()).toBe(models);
	});
	expect(first.getConfiguredCaptionModelsDir()).toBe(models);
	expect((await other.updateStorageLocations({ captionModels: null })).warnings).toEqual([]);
});

it("keeps an older instance's edits on disk without redirecting an active install", async () => {
	const storage = await freshModule();
	const models = path.join(mocked.userDataPath, "models");
	const settings = path.join(mocked.userDataPath, "storage-locations.json");
	await storage.withCaptionModelDownload(async () => {
		await fs.writeFile(settings, JSON.stringify({ captionModels: models }));
		await storage.updateStorageLocations({ exports: mocked.downloads });
		expect(storage.getConfiguredCaptionModelsDir()).toBeUndefined();
	});
	expect(storage.getConfiguredCaptionModelsDir()).toBeUndefined();
	expect(JSON.parse(await fs.readFile(settings, "utf8"))).toEqual({
		captionModels: models,
		exports: mocked.downloads,
	});
});

it("releases the shared model folder when an installer fails", async () => {
	const storage = await freshModule();
	await expect(
		storage.withCaptionModelDownload(async () => {
			throw new Error("download failed");
		}),
	).rejects.toThrow("download failed");
	expect((await storage.updateStorageLocations({ captionModels: null })).warnings).toEqual([]);
});

it("keeps the last usable model directory if settings become unreadable between installs", async () => {
	const storage = await freshModule();
	const settings = path.join(mocked.userDataPath, "storage-locations.json");
	const models = path.join(mocked.userDataPath, "my-models");
	await storage.updateStorageLocations({ captionModels: models });
	await fs.writeFile(settings, "{");
	const install = async () => storage.getConfiguredCaptionModelsDir();
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		await expect(storage.withCaptionModelDownload(install)).resolves.toBe(models);
		expect(log).toHaveBeenCalled();
	} finally {
		log.mockRestore();
	}
	await expect(storage.updateStorageLocations({ exports: mocked.downloads })).rejects.toThrow();
	expect(await fs.readFile(settings, "utf8")).toBe("{");
	await fs.writeFile(settings, "{}");
	await expect(storage.withCaptionModelDownload(install)).resolves.toBeUndefined();
});

it("recreates a removed scratch folder before the next export", async () => {
	const storage = await freshModule();
	const temp = path.join(mocked.userDataPath, "scratch");
	await storage.updateStorageLocations({ temp });
	await fs.rmdir(temp);
	const file = path.join(await storage.getTempStorageDir(), "test.txt");
	await fs.writeFile(file, "ok");
	expect(await fs.readFile(path.join(temp, "test.txt"), "utf8")).toBe("ok");
});
