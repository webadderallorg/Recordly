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
	vi.doUnmock("electron");
	vi.resetModules();
	for (const root of roots.splice(0)) {
		await fs.rm(root, { recursive: true, force: true });
	}
});

describe("preview proxy storage isolation", () => {
	it("uses appData as an isolated preview cache when a portable profile lives inside temp", async () => {
		const root = await workspace();
		const tempDir = path.join(root, "temp");
		const appDataDir = path.join(root, "appData");
		const userDataDir = path.join(tempDir, "Recordly", "data");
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

		const { isLinkedPreview, isPreviewCacheFile, previewDirectory } = await import("./storage");
		const cacheDir = previewDirectory(sessionDataDir);
		expect(path.dirname(cacheDir)).toBe(appDataDir);
		expect(isPreviewCacheFile(path.join(cacheDir, "clip.mp4"))).toBe(true);

		await fs.mkdir(cacheDir, { recursive: true });
		const cached = path.join(cacheDir, `${"a".repeat(64)}-1700000000000.mp4`);
		const hardlink = path.join(root, "linked.mp4");
		await fs.writeFile(cached, "preview");
		await fs.link(cached, hardlink);
		expect(await isLinkedPreview(await fs.lstat(hardlink, { bigint: true }))).toBe(true);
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

	it("keeps the profile sibling and ignores appData when userData is outside temp", async () => {
		const root = await workspace();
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
		expect(path.dirname(cacheDir)).toBe(path.join(root, "portable"));
		expect(isPreviewCacheFile(path.join(cacheDir, "clip.mp4"))).toBe(true);
		expect(
			isPreviewCacheFile(
				path.join(appDataDir, `Recordly-Previews-${"a".repeat(64)}`, "clip.mp4"),
			),
		).toBe(false);
	});
});
