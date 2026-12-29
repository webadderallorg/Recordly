import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ipcMain } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testAppDocument, testAppPath } from "../../testing/rendererFixture";

const state = vi.hoisted(() => ({
	allowed: new Set<string>(),
	assetRoot: "",
	userData: "",
	decode: vi.fn(),
	fetchUnsplash: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { getAppPath: () => testAppPath, isPackaged: true },
	ipcMain: { handle: vi.fn() },
	nativeImage: { createFromPath: state.decode },
	net: { fetch: state.fetchUnsplash },
}));
vi.mock("../../appPaths", () => ({
	get USER_DATA_PATH() {
		return state.userData;
	},
}));
vi.mock("../../rendererServer", () => ({
	getPackagedRendererBaseUrl: () => "http://127.0.0.1:43820",
}));
vi.mock("../project/manager", () => ({
	getAssetRootPath: () => state.assetRoot,
	isAllowedLocalReadPath: (candidate: string) => state.allowed.has(candidate),
}));
vi.mock("../utils", () => ({ normalizePath: (value: string) => path.resolve(value) }));

import { registerAssetHandlers } from "./assets";

let directory: string;
const frame = { url: `${testAppDocument}?windowType=editor` };
const trusted = { sender: { mainFrame: frame }, senderFrame: frame } as Electron.IpcMainInvokeEvent;
let handlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
beforeEach(async () => {
	directory = await fs.realpath(
		await fs.mkdtemp(path.join(os.tmpdir(), "recordly-assets-security-")),
	);
	state.assetRoot = directory;
	state.userData = path.join(directory, "user-data");
	state.decode.mockReset().mockReturnValue({
		isEmpty: () => false,
		getSize: () => ({ width: 100, height: 100 }),
		resize: () => ({ toJPEG: () => Buffer.from("jpeg") }),
	});
	state.allowed.clear();
	state.fetchUnsplash.mockReset();
	vi.mocked(ipcMain.handle).mockClear();
	registerAssetHandlers();
	handlers = new Map(vi.mocked(ipcMain.handle).mock.calls);
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await fs.rm(directory, { recursive: true, force: true });
});

it("reads approved imported, generated and bundled assets", async () => {
	for (const name of ["imported.jpg", "export.mp4", "bundled.svg"]) {
		const file = path.join(directory, name);
		await fs.writeFile(file, name);
		state.allowed.add(file);
		const result = await handlers.get("read-local-file")!(trusted, file);
		expect(result.success).toBe(true);
		expect(Buffer.from(result.data).toString()).toBe(name);
	}
});

it("rejects an existing unapproved file and a symlink to an unapproved target", async () => {
	const file = path.join(directory, "private.txt");
	await fs.writeFile(file, "private");
	const symlink = path.join(directory, "approved.jpg");
	await fs.symlink(file, symlink);
	state.allowed.add(symlink);
	for (const target of [file, symlink]) {
		expect(await handlers.get("read-local-file")!(trusted, target)).toMatchObject({
			success: false,
		});
	}
});

it("rejects foreign and embedded frames even for an approved file", async () => {
	const file = path.join(directory, "approved.jpg");
	await fs.writeFile(file, "image");
	state.allowed.add(file);
	for (const foreign of [false, true]) {
		const senderFrame = { url: foreign ? "https://foreign.test/" : frame.url };
		const event = {
			sender: foreign ? { mainFrame: senderFrame } : trusted.sender,
			senderFrame,
		};
		expect(
			await handlers.get("read-local-file")!(event as Electron.IpcMainInvokeEvent, file),
		).toMatchObject({
			success: false,
		});
	}
});

it("preserves the native packaged asset path metadata", () => {
	expect(handlers.get("get-asset-base-path")!(trusted)).toBe(
		pathToFileURL(`${state.assetRoot}${path.sep}`).href,
	);
});

const photoId = "mountain-id";
const trackingUrl = `https://api.unsplash.com/photos/${photoId}/download?ixid=test-tracking`;
const unsplashPhoto = {
	id: photoId,
	alt_description: "Mountain sunrise",
	urls: {
		raw: "https://images.unsplash.com/photo-mountains?ixid=test-tracking",
		thumb: "https://images.unsplash.com/photo-mountains?ixid=test-tracking&w=200",
	},
	links: {
		html: "https://unsplash.com/photos/mountain-id",
		download_location: trackingUrl,
	},
	user: { name: "Photo Artist", links: { html: "https://unsplash.com/@artist" } },
};

it("searches Unsplash in the main process and returns resized URLs with attribution", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
	state.fetchUnsplash.mockResolvedValueOnce(Response.json({ results: [unsplashPhoto] }));
	const result = await handlers.get("search-unsplash-wallpapers")!(
		trusted,
		"mountain lake",
		"test-session",
	);
	expect(result).toMatchObject({
		status: "ok",
		photos: [
			{
				id: photoId,
				title: "Mountain sunrise",
				imageUrl:
					"https://images.unsplash.com/photo-mountains?ixid=test-tracking&w=1920&fit=max&fm=jpg&q=82",
				previewUrl: "https://images.unsplash.com/photo-mountains?ixid=test-tracking&w=200",
				artist: "Photo Artist",
				artistUrl: "https://unsplash.com/@artist?utm_source=recordly&utm_medium=referral",
				downloadLocation: trackingUrl,
			},
		],
	});
	const [url, options] = state.fetchUnsplash.mock.calls[0];
	expect(new URL(url).searchParams.get("query")).toBe("mountain lake");
	expect(new URL(url).searchParams.get("orientation")).toBe("landscape");
	expect(new URL(url).searchParams.get("per_page")).toBe("30");
	expect(options).toMatchObject({
		redirect: "error",
		headers: { Authorization: "Client-ID test-key", "Accept-Version": "v1" },
	});
});

it("discovers landscape photos without an Unsplash search term", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
	const search = handlers.get("search-unsplash-wallpapers")!;
	expect(await search({} as Electron.IpcMainInvokeEvent)).toEqual({ status: "error" });
	expect(await search(trusted, " ", "test-session")).toEqual({ status: "error" });
	expect(state.fetchUnsplash).not.toHaveBeenCalled();

	state.fetchUnsplash.mockResolvedValueOnce(Response.json([unsplashPhoto]));
	expect(await search(trusted, undefined, "test-session")).toMatchObject({
		status: "ok",
		photos: [{ id: photoId, downloadLocation: trackingUrl }],
	});
	const [requestUrl] = state.fetchUnsplash.mock.calls[0];
	const url = new URL(requestUrl);
	expect(url.pathname).toBe("/photos/random");
	expect(Object.fromEntries(url.searchParams)).toEqual({
		orientation: "landscape",
		content_filter: "high",
		count: "30",
	});
});

it("reports missing Unsplash configuration and tracks only approved photo download locations", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "");
	const search = handlers.get("search-unsplash-wallpapers")!;
	const track = handlers.get("track-unsplash-wallpaper")!;
	expect(await search(trusted, "Mountains", "test-session")).toEqual({ status: "unconfigured" });
	expect(await track(trusted, trackingUrl)).toBe(false);
	expect(state.fetchUnsplash).not.toHaveBeenCalled();

	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
	expect(await track(trusted, "https://images.unsplash.com/photo-mountains")).toBe(false);
	expect(await track(trusted, "https://api.unsplash.com/me")).toBe(false);
	expect(await track({} as Electron.IpcMainInvokeEvent, trackingUrl)).toBe(false);
	expect(state.fetchUnsplash).not.toHaveBeenCalled();
	state.fetchUnsplash.mockResolvedValueOnce(
		Response.json({ url: "https://images.unsplash.com/photo-mountains" }),
	);
	expect(await track(trusted, trackingUrl)).toBe(true);
	expect(state.fetchUnsplash).toHaveBeenCalledExactlyOnceWith(trackingUrl, expect.any(Object));
});

it("tells the renderer when the Unsplash hourly quota is exhausted", async () => {
	vi.useFakeTimers({ now: new Date("2026-11-30T12:00:00Z"), toFake: ["Date"] });
	try {
		vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
		const search = handlers.get("search-unsplash-wallpapers")!;
		state.fetchUnsplash
			.mockResolvedValueOnce(new Response("", { status: 403 }))
			.mockResolvedValueOnce(
				new Response("Rate Limit Exceeded", {
					status: 403,
					headers: { "X-Ratelimit-Remaining": "0" },
				}),
			)
			.mockResolvedValueOnce(new Response("", { status: 429 }));
		// A 403 with quota left is a key problem, not a rate limit.
		expect(await search(trusted, "Mountains", "test-session")).toEqual({ status: "error" });
		expect(await search(trusted, "Mountains", "test-session")).toEqual({
			status: "rateLimited",
		});
		// During the cool-down Unsplash is not asked again.
		expect(await search(trusted, "Lakes", "test-session")).toEqual({ status: "rateLimited" });
		expect(state.fetchUnsplash).toHaveBeenCalledTimes(2);

		vi.setSystemTime(new Date("2026-11-30T12:10:01Z"));
		expect(await search(trusted, "Lakes", "test-session")).toEqual({ status: "rateLimited" });
		expect(state.fetchUnsplash).toHaveBeenCalledTimes(3);
	} finally {
		vi.useRealTimers();
	}
});

it("reuses recent answers and caps bursts of Unsplash searches", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
	const search = handlers.get("search-unsplash-wallpapers")!;
	state.fetchUnsplash.mockImplementation(async () => Response.json({ results: [unsplashPhoto] }));
	expect(await search(trusted, "Mountains", "test-session")).toMatchObject({ status: "ok" });
	expect(await search(trusted, " mountains ", "test-session")).toMatchObject({ status: "ok" });
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(1);

	for (let index = 1; index < 10; index += 1) {
		if (index === 8) {
			expect(await search(trusted, undefined, "test-session")).toEqual({
				status: "throttled",
			});
			expect(await search(trusted, "wallpaper", "test-session", true)).toEqual({
				status: "throttled",
			});
		}
		expect(await search(trusted, `term ${index}`, "test-session")).toMatchObject({
			status: "ok",
		});
	}
	expect(await search(trusted, "one too many", "test-session")).toEqual({ status: "throttled" });
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(10);
	// Cached wording still answers while throttled.
	expect(await search(trusted, "Mountains", "test-session")).toMatchObject({ status: "ok" });
});

it("stops asking Unsplash for a while once the quota is spent", async () => {
	vi.useFakeTimers({ now: new Date("2026-11-30T12:00:00Z"), toFake: ["Date"] });
	try {
		vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
		const search = handlers.get("search-unsplash-wallpapers")!;
		state.fetchUnsplash.mockResolvedValueOnce(
			Response.json(
				{ results: [unsplashPhoto] },
				{ headers: { "X-Ratelimit-Remaining": "0" } },
			),
		);
		expect(await search(trusted, "Mountains", "test-session")).toMatchObject({ status: "ok" });
		expect(await search(trusted, "Lakes", "test-session")).toEqual({ status: "rateLimited" });
		expect(state.fetchUnsplash).toHaveBeenCalledTimes(1);

		vi.setSystemTime(new Date("2026-11-30T12:10:01Z"));
		state.fetchUnsplash.mockResolvedValueOnce(Response.json({ results: [] }));
		expect(await search(trusted, "Lakes", "test-session")).toEqual({
			status: "ok",
			photos: [],
		});
	} finally {
		vi.useRealTimers();
	}
});

it("searches through the Recordly wallpaper service without sending any Unsplash key", async () => {
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", "https://wallpapers.recordly.dev/");
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "must-not-be-sent");
	const search = handlers.get("search-unsplash-wallpapers")!;
	const track = handlers.get("track-unsplash-wallpaper")!;
	state.fetchUnsplash
		.mockResolvedValueOnce(Response.json({ status: "ok", photos: [unsplashPhoto] }))
		.mockResolvedValueOnce(Response.json({ status: "throttled" }, { status: 429 }))
		.mockResolvedValueOnce(Response.json({ status: "ok" }));
	expect(await search(trusted, "Mountain lake", "test-session")).toMatchObject({
		status: "ok",
		photos: [{ id: photoId, downloadLocation: trackingUrl }],
	});
	const [searchUrl, searchInit] = state.fetchUnsplash.mock.calls[0];
	expect(searchUrl).toBe("https://wallpapers.recordly.dev/v1/photos?query=Mountain+lake");
	expect(searchInit.headers.Authorization).toBe("Bearer test-session");
	expect(JSON.stringify(searchInit)).not.toContain("must-not-be-sent");
	expect(await search(trusted, "Lakes", "test-session")).toEqual({ status: "throttled" });

	expect(await track(trusted, trackingUrl)).toBe(true);
	const [trackUrl, trackInit] = state.fetchUnsplash.mock.calls[2];
	expect(new URL(trackUrl).pathname).toBe("/v1/downloads");
	expect(new URL(trackUrl).searchParams.get("location")).toBe(trackingUrl);
	expect(trackInit).toMatchObject({ method: "POST", redirect: "error" });
	expect(JSON.stringify(trackInit)).not.toContain("must-not-be-sent");
});

it("treats a service-wide rate limit as a cool-down", async () => {
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", "https://wallpapers.recordly.dev");
	const search = handlers.get("search-unsplash-wallpapers")!;
	state.fetchUnsplash.mockResolvedValueOnce(
		Response.json({ status: "rateLimited" }, { status: 429 }),
	);
	expect(await search(trusted, "Mountains", "test-session")).toEqual({ status: "rateLimited" });
	expect(await search(trusted, "Lakes", "test-session")).toEqual({ status: "rateLimited" });
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(1);
});

it.each([
	"http://wallpapers.recordly.test",
	"https://user:pass@wallpapers.recordly.test",
	"https://wallpapers.recordly.dev/?token=1",
	"not a url",
])("ignores an unsafe wallpaper service address: %s", async (address) => {
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", address);
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "");
	expect(
		await handlers.get("search-unsplash-wallpapers")!(trusted, "Mountains", "test-session"),
	).toEqual({
		status: "unconfigured",
	});
	expect(state.fetchUnsplash).not.toHaveBeenCalled();
});

it("falls back to the Unsplash key bundled into development builds", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", undefined);
	vi.stubGlobal("__RECORDLY_UNSPLASH_ACCESS_KEY__", "bundled-key");
	try {
		state.fetchUnsplash.mockResolvedValueOnce(Response.json({ results: [] }));
		const search = handlers.get("search-unsplash-wallpapers")!;
		expect(await search(trusted, "Mountains", "test-session")).toEqual({
			status: "ok",
			photos: [],
		});
		expect(state.fetchUnsplash.mock.calls[0][1]).toMatchObject({
			headers: { Authorization: "Client-ID bundled-key" },
		});
	} finally {
		vi.unstubAllGlobals();
	}
});

it("rejects offline copies when the download report identifies another photo", async () => {
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", "https://wallpapers.recordly.dev");
	const save = handlers.get("save-unsplash-wallpaper-copy")!;
	state.fetchUnsplash.mockResolvedValueOnce(
		Response.json({ status: "ok", url: "https://images.unsplash.com/photo-other" }),
	);
	expect(await save(trusted, unsplashPhoto.urls.raw, trackingUrl)).toBe(false);
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(1);
});

it("saves a favorite as a reusable offline JPEG after reporting the download", async () => {
	vi.stubEnv("RECORDLY_UNSPLASH_ACCESS_KEY", "test-key");
	const save = handlers.get("save-unsplash-wallpaper-copy")!;
	const find = handlers.get("find-unsplash-wallpaper-copy")!;
	const imageUrl = unsplashPhoto.urls.raw;
	expect(await save(trusted, "https://foreign.test/photo.jpg", trackingUrl)).toBe(false);
	expect(await save({} as Electron.IpcMainInvokeEvent, imageUrl, trackingUrl)).toBe(false);
	expect(await find(trusted, imageUrl)).toBeNull();
	expect(state.fetchUnsplash).not.toHaveBeenCalled();

	const jpeg = await fs.readFile("tests/ui/fixtures/recording-thumbnail.jpg");
	state.fetchUnsplash
		.mockResolvedValueOnce(Response.json({ url: imageUrl }))
		.mockResolvedValueOnce(
			new Response(new Uint8Array(jpeg), { headers: { "content-type": "image/jpeg" } }),
		);
	expect(
		await Promise.all([
			save(trusted, imageUrl, trackingUrl),
			save(trusted, imageUrl, trackingUrl),
		]),
	).toEqual([true, true]);
	const localCopy = await find(trusted, unsplashPhoto.urls.thumb);
	expect(path.dirname(localCopy)).toBe(path.join(state.userData, "saved-unsplash-wallpapers"));
	expect(await fs.readFile(localCopy)).toEqual(jpeg);
	expect(await save(trusted, imageUrl, trackingUrl)).toBe(true);
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(2);
	expect(state.fetchUnsplash.mock.calls[0][0]).toBe(trackingUrl);
	const [cdnUrl, cdnOptions] = state.fetchUnsplash.mock.calls[1];
	expect(new URL(cdnUrl).searchParams.get("w")).toBe("1920");
	expect(cdnOptions.headers).toBeUndefined();
});

it("only decodes approved imported and bundled thumbnails", async () => {
	await fs.mkdir(path.join(directory, "wallpapers"));
	for (const [candidate, file] of [
		[path.join(directory, "imported.jpg"), path.join(directory, "imported.jpg")],
		["/wallpapers/bundled.jpg", path.join(directory, "wallpapers", "bundled.jpg")],
	]) {
		await fs.writeFile(file, "image");
		state.allowed.add(file);
		expect(
			await handlers.get("generate-wallpaper-thumbnail")!(trusted, candidate),
		).toMatchObject({ success: true, data: Buffer.from("jpeg") });
		expect(state.decode).toHaveBeenCalledWith(file);
	}
});

it("rejects unapproved thumbnail paths and foreign senders before native decoding", async () => {
	const file = path.join(directory, "private.jpg");
	await fs.writeFile(file, "private-image");
	const handler = handlers.get("generate-wallpaper-thumbnail")!;
	expect(await handler(trusted, file)).toMatchObject({ success: false });
	state.allowed.add(file);
	const senderFrame = { ...frame };
	expect(
		await handler({ sender: trusted.sender, senderFrame } as Electron.IpcMainInvokeEvent, file),
	).toMatchObject({ success: false });
	expect(state.decode).not.toHaveBeenCalled();
});

it("rejects thumbnail symlink targets outside approved paths", async () => {
	const target = path.join(directory, "private.jpg");
	const link = path.join(directory, "approved.jpg");
	await fs.writeFile(target, "private-image");
	await fs.symlink(target, link);
	state.allowed.add(link);
	expect(await handlers.get("generate-wallpaper-thumbnail")!(trusted, link)).toMatchObject({
		success: false,
	});
	expect(state.decode).not.toHaveBeenCalled();
});

it("keeps directory listings within the canonical asset root", async () => {
	state.assetRoot = path.join(directory, "assets");
	const outside = path.join(directory, "private");
	await fs.mkdir(state.assetRoot);
	await fs.mkdir(outside);
	await fs.writeFile(path.join(outside, "private.txt"), "private");
	await fs.writeFile(path.join(state.assetRoot, "bundled.jpg"), "image");
	await fs.symlink(outside, path.join(state.assetRoot, "escape"));
	const list = handlers.get("list-asset-directory")!;
	expect(await list(trusted, "")).toMatchObject({ success: true, files: ["bundled.jpg"] });
	expect(await list(trusted, "escape")).toMatchObject({ success: false });
	const senderFrame = { url: "https://foreign.test/" };
	const foreign = {
		sender: { mainFrame: senderFrame },
		senderFrame,
	} as Electron.IpcMainInvokeEvent;
	expect(await list(foreign, "")).toMatchObject({ success: false });
	expect(handlers.get("get-asset-base-path")!(foreign)).toBeNull();
});

it("rejects guests before cache lookup and keeps sessions off runtime override hosts", async () => {
	const search = handlers.get("search-unsplash-wallpapers")!;
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", "https://wallpapers.recordly.dev");
	state.fetchUnsplash.mockResolvedValueOnce(Response.json({ status: "ok", photos: [] }));
	expect(await search(trusted, "ocean", "test-session")).toMatchObject({ status: "ok" });
	expect(await search(trusted, "ocean")).toEqual({ status: "error" });
	expect(await search(trusted, undefined, "")).toEqual({ status: "error" });
	vi.stubEnv("RECORDLY_WALLPAPER_SEARCH_URL", "https://untrusted.example");
	expect(await search(trusted, "ocean", "other-session")).toEqual({ status: "unconfigured" });
	expect(state.fetchUnsplash).toHaveBeenCalledTimes(1);
});
