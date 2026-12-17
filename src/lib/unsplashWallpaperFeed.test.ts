import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UnsplashSearchResult, UnsplashWallpaper } from "./unsplashWallpapers";

function photo(id: string): UnsplashWallpaper {
	return {
		id,
		title: id,
		imageUrl: `https://images.unsplash.com/${id}`,
		previewUrl: `https://images.unsplash.com/${id}?w=200`,
		downloadLocation: `https://api.unsplash.com/photos/${id}/download`,
		artist: "Artist",
		artistUrl: "https://unsplash.com/@artist",
		pageUrl: `https://unsplash.com/photos/${id}`,
	};
}

const search = vi.fn<(term?: string) => Promise<UnsplashSearchResult>>();

async function loadFeed() {
	const { loadWallpaperFeed } = await import("./unsplashWallpaperFeed");
	return loadWallpaperFeed("session", [], () => false);
}

describe("wallpaper feed", () => {
	beforeEach(() => {
		vi.resetModules();
		search.mockReset();
		vi.stubGlobal("window", { electronAPI: { searchUnsplashWallpapers: search } });
	});
	afterEach(() => vi.unstubAllGlobals());

	it("reports a missing Unsplash key instead of an empty feed", async () => {
		search.mockResolvedValue({ status: "unconfigured" });
		expect(await loadFeed()).toEqual({ items: [], failure: "unconfigured" });
	});

	it("reports an outage when every search fails, and retries on the next load", async () => {
		search.mockResolvedValueOnce({ status: "error" }).mockRejectedValueOnce(new Error("ipc"));
		const { loadWallpaperFeed } = await import("./unsplashWallpaperFeed");
		expect(await loadWallpaperFeed("session", [], () => false)).toEqual({
			items: [],
			failure: "error",
		});

		search.mockResolvedValue({ status: "ok", photos: [photo("a")] });
		expect(await loadWallpaperFeed("session", [], () => false)).toEqual({
			items: [{ photo: photo("a"), term: undefined }],
		});
	});

	it("explains an exhausted Unsplash quota", async () => {
		search.mockImplementation(async (term) =>
			term ? { status: "error" } : { status: "rateLimited" },
		);
		expect(await loadFeed()).toEqual({ items: [], failure: "rateLimited" });
	});

	it("preserves the original query when case folding would exceed the IPC limit", async () => {
		const term = "İ".repeat(150);
		search.mockResolvedValue({ status: "ok", photos: [] });
		const { loadWallpaperFeed } = await import("./unsplashWallpaperFeed");
		await loadWallpaperFeed("session", [{ term, slots: 2 }], () => false);
		expect(search).toHaveBeenCalledWith(term, "session");
	});

	it("asks a fast searcher to wait", async () => {
		search.mockResolvedValue({ status: "throttled" });
		expect(await loadFeed()).toEqual({ items: [], failure: "throttled" });
	});

	it("shows what loaded when only some searches fail", async () => {
		search.mockImplementation(async (term) =>
			term ? { status: "error" } : { status: "ok", photos: [photo("a")] },
		);
		expect(await loadFeed()).toEqual({ items: [{ photo: photo("a"), term: undefined }] });
	});
});
