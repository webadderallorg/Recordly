import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const roots: string[] = [];

async function workspace() {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "recordly-storage-")));
	roots.push(root);
	return root;
}

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.doUnmock("electron");
	vi.doUnmock("../../instanceSession");
	vi.resetModules();
	for (const root of roots.splice(0)) {
		await fs.rm(root, { recursive: true, force: true });
	}
});

describe("preview proxy storage isolation", () => {
	it("uses appData as an isolated preview cache after Windows portable startup overrides", async () => {
		const root = await workspace();
		const tempDir = path.join(root, "temp");
		const appDataDir = path.join(root, "appData");
		const portableDir = path.join(tempDir, "Recordly");
		const userDataDir = path.join(portableDir, "data");
		const sessionDataDir = path.join(userDataDir, "session");
		const appDir = path.join(root, "app");
		await Promise.all(
			[tempDir, appDataDir, sessionDataDir, appDir].map((dir) =>
				fs.mkdir(dir, { recursive: true }),
			),
		);

		// On Windows, Electron maps both "cache" and "appData" to DIR_ROAMING_APP_DATA.
		const paths = new Map<string, string>([
			["temp", tempDir],
			["appData", appDataDir],
			["cache", appDataDir],
			["userCache", path.join(appDataDir, "Recordly")],
			["userData", path.join(appDataDir, "Recordly")],
			["sessionData", path.join(appDataDir, "Recordly")],
		]);
		const resolveAlias = (name: string) => (name === "cache" ? "appData" : name);
		const setPath = vi.fn((name: string, target: string) => {
			paths.set(resolveAlias(name), target);
		});
		const getPath = (name: string) => paths.get(resolveAlias(name)) ?? path.join(root, name);

		vi.doMock("electron", () => ({
			app: {
				isPackaged: true,
				once: vi.fn(),
				getAppPath: () => appDir,
				getPath,
				setPath,
			},
			shell: { trashItem: vi.fn() },
		}));
		vi.doMock("../../instanceSession", () => ({
			hasOtherLiveInstance: vi.fn(),
			reserveInstanceSession: vi.fn(),
			shareSafeStorageKeyWhenReady: vi.fn(),
			withIdleSession: vi.fn(),
		}));

		const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		const storeDescriptor = Object.getOwnPropertyDescriptor(process, "windowsStore");
		const resourcesDescriptor = Object.getOwnPropertyDescriptor(process, "resourcesPath");
		Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
		Object.defineProperty(process, "windowsStore", { configurable: true, value: false });
		Object.defineProperty(process, "resourcesPath", { configurable: true, value: appDir });
		vi.stubEnv("VITE_DEV_SERVER_URL", "");
		vi.stubEnv("PORTABLE_EXECUTABLE_DIR", portableDir);
		try {
			await import("../../appPaths");
			expect(setPath).toHaveBeenCalledWith("userCache", path.join(userDataDir, "Cache"));
			expect(setPath).not.toHaveBeenCalledWith("cache", expect.anything());
			expect(getPath("appData")).toBe(appDataDir);

			const { isLinkedPreview, isPreviewCacheFile, previewDirectory } = await import(
				"./storage"
			);
			const cacheDir = previewDirectory(sessionDataDir);
			expect(path.dirname(cacheDir)).toBe(appDataDir);
			expect(isPreviewCacheFile(path.join(cacheDir, "clip.mp4"))).toBe(true);

			await fs.mkdir(cacheDir, { recursive: true });
			const cached = path.join(cacheDir, `${"a".repeat(64)}-1700000000000.mp4`);
			const hardlink = path.join(root, "linked.mp4");
			await fs.writeFile(cached, "preview");
			await fs.link(cached, hardlink);
			expect(await isLinkedPreview(await fs.lstat(hardlink, { bigint: true }))).toBe(true);
		} finally {
			if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
			if (storeDescriptor) Object.defineProperty(process, "windowsStore", storeDescriptor);
			else delete process.windowsStore;
			if (resourcesDescriptor)
				Object.defineProperty(process, "resourcesPath", resourcesDescriptor);
			else delete (process as { resourcesPath?: string }).resourcesPath;
		}
	});

	it("still throws when both the profile sibling and appData fall inside temp", async () => {
		const root = await workspace();
		const tempDir = path.join(root, "temp");
		const appDataDir = path.join(tempDir, "appData");
		const userDataDir = path.join(tempDir, "Recordly", "data");
		const sessionDataDir = path.join(userDataDir, "session");
		const appDir = path.join(root, "app");
		await Promise.all(
			[appDataDir, sessionDataDir, appDir].map((dir) => fs.mkdir(dir, { recursive: true })),
		);
		vi.doMock("electron", () => ({
			app: {
				isPackaged: false,
				getAppPath: () => appDir,
				getPath: (name: string) => {
					if (name === "temp") return tempDir;
					if (name === "appData") return appDataDir;
					if (name === "userData") return userDataDir;
					if (name === "sessionData") return sessionDataDir;
					return path.join(root, name);
				},
			},
			shell: { trashItem: vi.fn() },
		}));

		const { previewDirectory } = await import("./storage");
		expect(() => previewDirectory(sessionDataDir)).toThrow("No isolated preview directory");
	});

	it("recognises the resolved profile sibling and ignores unrelated appData caches", async () => {
		// Keep the original spelling (including a Windows short TEMP path)
		// for Electron's settings, but resolve the destination as export does.
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-storage-"));
		roots.push(root);
		const tempDir = path.join(root, "temp");
		const appDataDir = path.join(root, "appData");
		const userDataDir = path.join(root, "portable", "data");
		const sessionDataDir = path.join(userDataDir, "session");
		const appDir = path.join(root, "app");
		await Promise.all(
			[tempDir, appDataDir, sessionDataDir, appDir].map((dir) =>
				fs.mkdir(dir, { recursive: true }),
			),
		);
		vi.doMock("electron", () => ({
			app: {
				isPackaged: false,
				getAppPath: () => appDir,
				getPath: (name: string) => {
					if (name === "temp") return tempDir;
					if (name === "appData") return appDataDir;
					if (name === "userData") return userDataDir;
					if (name === "sessionData") return sessionDataDir;
					return path.join(root, name);
				},
			},
			shell: { trashItem: vi.fn() },
		}));

		const { isPreviewCacheFile, previewDirectory } = await import("./storage");
		const cacheDir = previewDirectory(sessionDataDir);
		await fs.mkdir(cacheDir);
		const resolvedCache = await fs.realpath(cacheDir);
		expect(path.dirname(resolvedCache)).toBe(await fs.realpath(path.join(root, "portable")));
		expect(isPreviewCacheFile(path.join(resolvedCache, "clip.mp4"))).toBe(true);
		const session = await fs.realpath(sessionDataDir);
		expect(isPreviewCacheFile(path.join(session, "preview-proxies", "clip.mp4"))).toBe(true);
		expect(
			isPreviewCacheFile(
				path.join(appDataDir, `Recordly-Previews-${"a".repeat(64)}`, "clip.mp4"),
			),
		).toBe(false);
	});
});
