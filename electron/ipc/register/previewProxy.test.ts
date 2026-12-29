import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { closeSync } from "node:fs";
import fs from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import {
	Conversion,
	Input,
	MP4,
	Mp4OutputFormat,
	Output,
	StreamTarget,
	UrlSource,
} from "mediabunny";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function renderer(url = "http://127.0.0.1:43820/?windowType=editor") {
	const mainFrame = { url };
	return {
		sender: Object.assign(new EventEmitter(), {
			mainFrame,
			send: vi.fn(),
			isDestroyed: () => false,
		}),
		senderFrame: mainFrame,
	};
}

describe("preview proxy IPC", () => {
	let root: string;
	let profile: string;
	let directory: string;
	let source: string;
	let owner: ReturnType<typeof renderer>;
	let server: Server;
	let approved: Set<string>;
	const handlers = new Map<string, Parameters<Electron.IpcMain["handle"]>[1]>();
	const runNative =
		vi.fn<
			(options: {
				openApprovedSource: () => number;
				signal: AbortSignal;
				onProgress: (progress: number) => void;
				write: (chunk: Uint8Array) => Promise<void>;
				reset: () => Promise<void>;
			}) => Promise<NativePreviewBackend>
		>();
	const run = (action: string, sender: ReturnType<typeof renderer>, ...args: unknown[]) =>
		handlers.get(`${action}-preview-proxy`)!(
			sender as unknown as Electron.IpcMainInvokeEvent,
			...args,
		);
	const open = () => run("open", owner, source);
	const write = (id: string, position: number, chunk: Uint8Array) =>
		run("write", owner, id, position, chunk);
	const finish = (id: string, keep: boolean) => run("finish", owner, id, keep);

	beforeEach(async () => {
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "recordly-preview-")));
		profile = path.join(root, "profile");

		source = path.join(root, "imported.mp4");
		await fs.mkdir(profile);
		await fs.copyFile("tests/ui/fixtures/preview.mp4", source);
		owner = renderer();
		vi.resetModules();
		vi.doMock("electron", () => ({
			shell: {
				trashItem: vi.fn(async (file: string) =>
					fs.rename(file, path.join(root, "trashed-" + path.basename(file))),
				),
			},
			app: {
				getAppPath: () => path.join(root, "app"),
				getPath: (key: string) =>
					["userData", "sessionData"].includes(key) ? profile : path.join(root, key),
			},
			ipcMain: {
				handle: (name: string, handler: Parameters<Electron.IpcMain["handle"]>[1]) =>
					handlers.set(name, handler),
			},
		}));
		vi.doMock("../../rendererServer", () => ({
			getPackagedRendererBaseUrl: () => "http://127.0.0.1:43820",
		}));
		vi.doMock("../preview-proxy/nativeTranscode", () => ({ runNativePreviewProxy: runNative }));
		const storage = await import("../preview-proxy/storage");
		directory = storage.previewDirectory(profile);
		const media = await import("../../mediaServer");
		server = media.createMediaServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing TCP address");
		vi.spyOn(media, "getMediaServerBaseUrl").mockReturnValue(
			`http://127.0.0.1:${address.port}`,
		);
		approved = (await import("../state")).approvedLocalReadPaths;
		approved.add(source);
		// Registration starts a background sweep. Let it finish before a test
		// creates legacy files and runs a second sweep over the same profile.
		const startupCleanup = vi.spyOn(storage, "clearLegacySessions");
		(await import("./previewProxy")).registerPreviewProxyHandlers();
		await Promise.all(startupCleanup.mock.results.map(({ value }) => value));
	});
	afterEach(async () => {
		owner.sender.emit("destroyed");
		server?.closeAllConnections();
		if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
		vi.restoreAllMocks();
		vi.doUnmock("electron");
		vi.doUnmock("../../rendererServer");
		vi.doUnmock("../preview-proxy/nativeTranscode");
		runNative.mockReset();
		handlers.clear();
		await fs.rm(root, { recursive: true, force: true });
	});

	it("round trips a seekable MP4 through the existing capability/range server, then reuses it", async () => {
		const original = await fs.readFile(source);
		const session = await open();
		expect(session.url).toBeUndefined();
		expect((await fetch(session.sourceUrl)).status).toBe(200);
		await Promise.all([
			write(session.id, 0, new Uint8Array(32)),
			write(session.id, 32, original.subarray(32)),
			write(session.id, 0, original.subarray(0, 32)),
		]);
		expect(await fs.readdir(directory)).toEqual([`${session.id}.part`]);
		const { url } = await finish(session.id, true);
		const range = await fetch(url, { headers: { Range: "bytes=4-7" } });
		expect(range.status).toBe(206);
		expect(await range.text()).toBe("ftyp");
		const unsigned = new URL(url);
		unsigned.searchParams.delete("token");
		expect((await fetch(unsigned)).status).toBe(403);
		expect(await fs.readFile(source)).toEqual(original);
		expect(await fs.readFile(unsigned.searchParams.get("path")!)).toEqual(original);
		const hit = await open();
		expect(hit.url).toBe(url);
		await run("release", owner, session.id);
		await run("release", owner, hit.id);
		expect(owner.sender.listenerCount("destroyed")).toBe(0);
		await expect(write(hit.id, 0, original)).rejects.toThrow("Unknown proxy");
		await fs.appendFile(source, "changed");
		const changed = await open();
		expect(changed.url).toBeUndefined();
		await finish(changed.id, false);
	});

	it("refuses to issue a URL if the source changes during publication", async () => {
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		const rename = fs.rename;
		vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
			await rename(from, to);
			await fs.appendFile(source, "changed");
		});
		await expect(finish(id, true)).rejects.toThrow("Mismatched preview source");
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("notifies buffered readers immediately on a project change", async () => {
		const { replaceApprovedSessionLocalReadPaths } = await import("../project/manager");
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		const { url } = await finish(id, true);
		await replaceApprovedSessionLocalReadPaths([]);
		expect(owner.sender.send).toHaveBeenCalledWith("preview-proxy-invalidated", id);
		expect((await fetch(url)).status).toBe(403);
	});
	it("retires an active preview when its recording changes without reopening", async () => {
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		const { url } = await finish(id, true);
		expect((await fetch(url)).status).toBe(200);
		await fs.appendFile(source, "changed");
		expect((await fetch(url)).status).toBe(403);
		await vi.waitFor(
			() => expect(owner.sender.send).toHaveBeenCalledWith("preview-proxy-invalidated", id),
			{ timeout: 5000 },
		);
	});
	it("keeps a live URL on reopen only while the approved recording version matches", async () => {
		const { replaceApprovedSessionLocalReadPaths: reopen } = await import("../project/manager");
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		const { url } = await finish(id, true);
		await reopen([source]);
		expect((await fetch(url)).status).toBe(200);
		await reopen([], () => false);
		expect((await fetch(url)).status).toBe(200);
		await fs.appendFile(source, "changed");
		await reopen([source]);
		expect((await fetch(url)).status).toBe(403);
		await run("release", owner, id);
	});

	it("never reuses worker output across documents even after all readers leave", async () => {
		const first = await open();
		await write(first.id, 0, await fs.readFile(source));
		await finish(first.id, true);
		await run("release", owner, first.id);
		const other = renderer();
		const foreign = await run("open", other, source);
		expect(foreign.url).toBeUndefined();
		await run("finish", other, foreign.id, false);
		owner.sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
		const next = await open();
		expect(next.url).toBeUndefined();
		await finish(next.id, false);
	});

	it("rejects replacement footage before native reads", async () => {
		const { id } = await open();
		await fs.rename(source, source + ".old");
		await fs.copyFile(source + ".old", source);
		runNative.mockImplementationOnce(async ({ openApprovedSource }) => {
			closeSync(openApprovedSource());
			return { backend: "ffmpeg-vaapi" };
		});
		await expect(run("transcode-native", owner, id)).rejects.toThrow("Changed preview source");
		await finish(id, false);
	});

	it("evicts superseded generations without revoking a second active lease", async () => {
		const bytes = await fs.readFile(source);
		const first = await open();
		await write(first.id, 0, bytes);
		const { url } = await finish(first.id, true);
		const other = renderer();
		const hit = await open();
		expect(hit.url).toBe(url);
		await run("release", other, hit.id);
		await run("release", owner, first.id);
		await run("release", owner, first.id);
		for (let i = 0; i < 14; i++) {
			const next = await run("open", owner, source, true);
			await write(next.id, 0, bytes);
			await finish(next.id, true);
			await run("release", owner, next.id);
		}
		expect((await fs.readdir(directory)).length).toBeLessThanOrEqual(12);
		expect((await fetch(url)).status).toBe(200);
		owner.sender.emit("render-process-gone");
		expect(approved.has(new URL(url).searchParams.get("path")!)).toBe(false);
		expect(owner.sender.listenerCount("destroyed")).toBe(0);
	});

	it("reuses existing 1440p proxies and caches 540p independently for the same source", async () => {
		const bytes = await fs.readFile(source);
		const original = await open();
		await write(original.id, 0, bytes);
		const standard = await finish(original.id, true);
		expect((await run("open", owner, source, false, "1440p")).url).toBe(standard.url);
		const fast = await run("open", owner, source, false, "540p");
		expect(fast.url).toBeUndefined();
		runNative.mockImplementationOnce(async ({ write }) => {
			await write(bytes);
			return { backend: "ffmpeg-vaapi" };
		});
		await run("transcode-native", owner, fast.id);
		expect(runNative).toHaveBeenCalledWith(expect.objectContaining({ profile: "540p" }));
		const result = await finish(fast.id, true);
		expect(result.url).not.toBe(standard.url);
		expect((await run("open", owner, source, false, "540p")).url).toBe(result.url);
		expect((await open()).url).toBe(standard.url);
	});

	it("rejects unknown profiles before opening a file or allocating a job", async () => {
		for (const value of ["2160p", "__proto__", "toString", null, { height: 540 }]) {
			await expect(run("open", owner, source, false, value)).rejects.toThrow("unavailable");
		}
		expect(owner.sender.listenerCount("destroyed")).toBe(0);
		expect(await fs.readdir(profile)).toEqual([]);
	});

	it("requires an approved local video, trusted top frame and matching owner", async () => {
		await expect(run("open", renderer("https://example.test/"), source)).rejects.toThrow();
		await expect(
			run("open", { ...owner, senderFrame: { ...owner.senderFrame } }, source),
		).rejects.toThrow();
		await expect(run("open", owner, "relative.mp4")).rejects.toThrow();
		approved.clear();
		await expect(open()).rejects.toThrow("Unapproved");
		approved.add(source);
		const { id } = await open();
		await expect(run("write", renderer(), id, 0, new Uint8Array(1))).rejects.toThrow(
			"Unknown proxy",
		);
		await expect(run("finish", renderer(), id, true)).rejects.toThrow("Unknown proxy");
		await finish(id, false);
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("accepts Mediabunny StreamTarget's actual out-of-order MP4 header writes", async () => {
		const { id, sourceUrl } = await open();
		const input = new Input({ formats: [MP4], source: new UrlSource(sourceUrl) });
		const output = new Output({
			format: new Mp4OutputFormat({ fastStart: false }),
			// A small chunk forces a real seek back across chunk boundaries in the fixture.
			target: new StreamTarget(
				new WritableStream({
					write: ({ position, data }) => write(id, position, data),
				}),
				{ chunked: true, chunkSize: 1024 },
			),
		});
		try {
			// Remux without WebCodecs. Renderer tests cover the actual downscale.
			const conversion = await Conversion.init({ input, output, tracks: "primary" });
			await conversion.execute();
			const { url } = await finish(id, true);
			const proxy = new Input({ formats: [MP4], source: new UrlSource(url) });
			try {
				expect(await proxy.getPrimaryVideoTrack()).not.toBeNull();
				expect(await proxy.computeDuration()).toBeCloseTo(await input.computeDuration(), 2);
			} finally {
				proxy.dispose();
			}
		} finally {
			input.dispose();
		}
	});

	it("streams native HDR output through the same bounded writer and approved session", async () => {
		const original = await fs.readFile(source);
		const session = await open();
		let resume!: () => void;
		const paused = new Promise<void>((resolve) => {
			resume = resolve;
		});
		runNative.mockImplementationOnce(
			async ({ openApprovedSource, onProgress, reset, write }) => {
				closeSync(openApprovedSource());
				onProgress(0.35);
				await paused;
				await write(new Uint8Array(64).fill(17));
				await reset();
				await write(original.subarray(0, 32));
				await write(original.subarray(32));
				return { backend: "ffmpeg-cpu", fallback: "vaapi-failed" };
			},
		);
		await expect(run("transcode-native", renderer(), session.id)).rejects.toThrow(
			"Unknown proxy",
		);
		const encoding = run("transcode-native", owner, session.id);
		expect(await run("progress", owner, session.id)).toBe(0.35);
		await expect(write(session.id, 0, original)).rejects.toThrow("already transcoding");
		resume();
		await encoding;
		const { url } = await finish(session.id, true);
		expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(original);
		expect(await fs.readFile(source)).toEqual(original);
	});

	it("binds native input to the live approval set even before renderer cancellation", async () => {
		const { id } = await open();
		runNative.mockImplementationOnce(async ({ openApprovedSource }) => {
			closeSync(openApprovedSource());
			approved.clear();
			approved.add(path.join(root, "another.mp4"));
			openApprovedSource();
			return { backend: "ffmpeg-vaapi" };
		});
		await expect(run("transcode-native", owner, id)).rejects.toThrow("Preview canceled");
		await expect(finish(id, false)).resolves.toEqual({});
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("reclaims abandoned writers while allowing active work to continue", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const a = await open();
			const b = await open();
			vi.advanceTimersByTime(90000);
			await write(b.id, 0, new Uint8Array(8));
			vi.advanceTimersByTime(31000);
			await expect(write(a.id, 0, new Uint8Array(8))).rejects.toThrow("Unknown proxy");
			await finish(b.id, false);
		} finally {
			vi.useRealTimers();
		}
		await vi.waitFor(async () => expect(await fs.readdir(directory)).toEqual([]));
	});
	it("holds a canceled native slot until teardown completes", async () => {
		const { id } = await open();
		const next = renderer();
		const second = await run("open", next, source);
		let resume!: () => void;
		runNative.mockImplementationOnce(async ({ signal }) => {
			await new Promise<void>((resolve) => {
				resume = resolve;
			});
			signal.throwIfAborted();
			return { backend: "ffmpeg-vaapi" };
		});
		const encoding = run("transcode-native", owner, id);
		owner.sender.emit("render-process-gone");
		await expect(write(id, 0, new Uint8Array(8))).rejects.toThrow("Unknown proxy");
		await expect(run("open", next, source)).rejects.toThrow("unavailable");
		resume();
		await expect(encoding).rejects.toThrow();
		await vi.waitFor(() => expect(owner.sender.listenerCount("destroyed")).toBe(0));
		const third = await run("open", next, source);
		await run("finish", next, second.id, false);
		await run("finish", next, third.id, false);
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("aborts native encoding on cancel and removes its partial output", async () => {
		const { id } = await open();
		runNative.mockImplementationOnce(
			({ signal }) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				}),
		);
		const rejected = expect(run("transcode-native", owner, id)).rejects.toThrow();
		await expect(finish(id, false)).resolves.toEqual({});
		await rejected;
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("closes a writer even when the owner goes away before open resolves", async () => {
		const opening = open();
		owner.sender.emit("destroyed");
		await expect(opening).rejects.toThrow("Preview canceled");
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("keeps the previous generation readable during a retry and gives the new MP4 its own URL", async () => {
		const bytes = await fs.readFile(source);
		const first = await open();
		await write(first.id, 0, bytes);
		const { url } = await finish(first.id, true);
		const retry = await run("open", owner, source, true);
		expect(retry.url).toBeUndefined();
		expect((await open()).url).toBe(url);
		await write(retry.id, 0, bytes);
		const next = await finish(retry.id, true);
		expect(next.url).not.toBe(url);
		expect((await open()).url).toBe(next.url);
		expect((await fetch(url, { headers: { Range: "bytes=4-7" } })).status).toBe(206);
	});

	it("drains in-flight writes but rejects new ones as soon as cancellation begins", async () => {
		const { id } = await open();
		const chunk = new Uint8Array(1024 ** 2);
		const writes = [write(id, 0, chunk), write(id, chunk.length, chunk)];
		const canceled = finish(id, false);
		await expect(write(id, 0, chunk)).rejects.toThrow("Unknown proxy");
		await Promise.all([...writes, canceled]);
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("protects a just-published file from eviction while the writer is still finishing", async () => {
		const { PreviewProxyCache } = await import("../preview-proxy/cache");
		const cache = await PreviewProxyCache.prepare(profile);
		vi.spyOn(PreviewProxyCache, "prepare").mockResolvedValueOnce(cache);
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));

		// Model another job consuming the entire quota as soon as publish releases the queue.
		const publish = cache.publish.bind(cache);
		vi.spyOn(cache, "publish").mockImplementationOnce(async (...args) => {
			const result = await publish(...args);
			await expect(
				cache.reserve(path.join(directory, "next.part"), 2 * 1024 ** 3),
			).rejects.toThrow("Preview cache full");
			return result;
		});
		const { url } = await finish(id, true);
		expect(cache.publish).toHaveBeenCalledOnce();
		expect((await fetch(url, { headers: { Range: "bytes=4-7" } })).status).toBe(206);
	});

	it.each([
		"project replacement",
		"owner navigation",
	])("does not grant or retain a proxy after %s during publication", async (change) => {
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		const media = await import("../../mediaServer");
		const sign = vi.spyOn(media, "buildMediaUrl");
		const replacement = path.join(root, "another.mp4");
		const rename = fs.rename;
		vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
			await rename(from, to);
			if (change === "project replacement") {
				approved.clear();
				approved.add(replacement);
			} else {
				owner.sender.emit("did-start-navigation", {
					isMainFrame: true,
					isSameDocument: false,
				});
			}
		});

		await expect(finish(id, true)).rejects.toThrow("Preview canceled");
		expect(sign).not.toHaveBeenCalled();
		expect([...approved]).toEqual([change === "project replacement" ? replacement : source]);
		expect(await fs.readdir(directory)).toEqual([]);
		expect(owner.sender.listenerCount("destroyed")).toBe(0);
	});

	it("accounts for overlapping conversions before any disk write can exceed the 2 GiB limit", async () => {
		const { PreviewProxyCache } = await import("../preview-proxy/cache");
		const cache = await PreviewProxyCache.prepare(profile);
		const a = path.join(directory, "a.part");
		const b = path.join(directory, "b.part");
		await cache.reserve(a, 2 * 1024 ** 3 - 10);
		await cache.reserve(b, 10);
		await expect(cache.reserve(b, 11)).rejects.toThrow("Preview cache full");
		await cache.discard(a);
		await cache.reserve(b, 11);
	});

	it("rejects sparse, malformed and oversized writes and never publishes empty or changed files", async () => {
		const { id } = await open();
		for (const position of [-1, 0.5, NaN, Infinity, 1]) {
			await expect(write(id, position, new Uint8Array(1))).rejects.toThrow();
		}
		await expect(write(id, 0, new Uint8Array(4 * 1024 ** 2 + 1))).rejects.toThrow();
		await expect(run("write", owner, id, 0, "text")).rejects.toThrow();
		await expect(finish(id, true)).rejects.toThrow();
		const second = await open();
		await write(second.id, 0, await fs.readFile(source));
		await fs.appendFile(source, "changed");
		await expect(finish(second.id, true)).rejects.toThrow("Changed preview source");
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it("lets the HDR worker retry with a fresh writer after a native write fails", async () => {
		const { PreviewProxyCache } = await import("../preview-proxy/cache");
		const bytes = await fs.readFile(source);
		const { id } = await open();
		runNative.mockImplementationOnce(async ({ write }) => {
			await write(bytes.subarray(0, 32));
			vi.spyOn(PreviewProxyCache.prototype, "reserve").mockRejectedValueOnce(
				new Error("Disk full"),
			);
			await write(bytes.subarray(32));
			return { backend: "ffmpeg-vaapi" };
		});
		await expect(run("transcode-native", owner, id)).rejects.toThrow("Disk full");
		await expect(finish(id, false)).resolves.toEqual({});
		expect(await fs.readdir(directory)).toEqual([]);
		const retry = await run("open", owner, source, true);
		await write(retry.id, 0, bytes);
		const { url } = await finish(retry.id, true);
		expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(bytes);
	});

	it("still reports cleanup failures when discarding after a failed write", async () => {
		const { PreviewProxyCache } = await import("../preview-proxy/cache");
		const { id } = await open();
		vi.spyOn(PreviewProxyCache.prototype, "reserve").mockRejectedValueOnce(
			new Error("Disk full"),
		);
		await expect(write(id, 0, new Uint8Array(8))).rejects.toThrow("Disk full");
		vi.spyOn(PreviewProxyCache.prototype, "discard").mockRejectedValueOnce(
			new Error("Cleanup failed"),
		);
		await expect(finish(id, false)).rejects.toThrow("Cleanup failed");
	});

	it("never publishes a failed write or a proxy for a revoked source", async () => {
		const { PreviewProxyCache } = await import("../preview-proxy/cache");
		const bytes = await fs.readFile(source);
		const first = await open();
		vi.spyOn(PreviewProxyCache.prototype, "reserve").mockRejectedValueOnce(
			new Error("Disk full"),
		);
		await expect(write(first.id, 0, bytes)).rejects.toThrow("Disk full");
		await expect(finish(first.id, true)).rejects.toThrow("Disk full");
		const second = await open();
		await write(second.id, 0, bytes);
		approved.clear();
		await expect(finish(second.id, true)).rejects.toThrow("Changed preview source");
		expect(await fs.readdir(directory)).toEqual([]);
	});

	it.each([
		"destroyed",
		"render-process-gone",
		"did-start-navigation",
	])("cleans up on %s", async (event) => {
		const { id } = await open();
		owner.sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
		await write(id, 0, new Uint8Array(8));
		owner.sender.emit(event, { isMainFrame: true, isSameDocument: false });
		await expect(finish(id, true)).rejects.toThrow("Unknown proxy");
		await vi.waitFor(async () => expect(await fs.readdir(directory)).toEqual([]));
		expect(owner.sender.listenerCount("destroyed")).toBe(0);
	});

	it("cleans orphaned partial files and evicts old proxies, not unrelated files", async () => {
		await fs.mkdir(directory);
		await fs.writeFile(path.join(directory, `${randomUUID()}.part`), "stale");
		await fs.writeFile(path.join(directory, "other.mp4"), "unrelated");
		for (let i = 0; i < 12; i++) {
			const file = path.join(
				directory,
				`${i.toString(16).padStart(64, "0")}-1000000000000.mp4`,
			);
			await fs.writeFile(file, "cached");
			await fs.utimes(file, i + 1, i + 1);
		}
		const { id } = await open();
		await write(id, 0, await fs.readFile(source));
		await finish(id, true);
		const files = await fs.readdir(directory);
		expect(files).toHaveLength(13);
		expect(files).toContain("other.mp4");
		expect(files).not.toContain(`${"0".repeat(64)}-1000000000000.mp4`);
	});

	it("stores new previews outside legacy readable roots and cleans only obsolete generations", async () => {
		const { clearLegacyPreviews, previewDirectory } = await import("../preview-proxy/storage");
		expect(path.dirname(directory)).toBe(root);
		expect(previewDirectory(path.join(profile, "instance-sessions", "slot-1"))).not.toBe(
			directory,
		);
		const legacy = path.join(profile, "preview-proxies");
		await fs.mkdir(legacy);
		await fs.writeFile(path.join(legacy, "a".repeat(64) + "-1700000000000.mp4"), "old");
		await fs.writeFile(path.join(legacy, randomUUID() + ".part"), "old");
		await fs.writeFile(path.join(legacy, "personal.mp4"), "user");
		await clearLegacyPreviews(profile);
		expect(await fs.readdir(legacy)).toEqual(["personal.mp4"]);
		const name = "a".repeat(64) + "-1700000000000.mp4";
		expect(await fs.readFile(path.join(root, "trashed-" + name), "utf8")).toBe("old");
		const { shell } = await import("electron");
		vi.mocked(shell.trashItem).mockRejectedValueOnce(new Error("Trash unavailable"));
		const ambiguous = path.join(legacy, name);
		await fs.writeFile(ambiguous, "export");
		await expect(clearLegacyPreviews(profile)).rejects.toThrow("Trash unavailable");
		expect(await fs.readFile(ambiguous, "utf8")).toBe("export");
		const { id } = await open();
		expect(await fs.readdir(directory)).toEqual([id + ".part"]);
		await finish(id, false);
	});

	it("cleans idle legacy slots without touching a live process", async () => {
		const { clearLegacySessions } = await import("../preview-proxy/storage");
		const slots = path.join(profile, "instance-sessions");
		const locks = path.join(slots, ".locks");
		await fs.mkdir(locks, { recursive: true });
		await fs.writeFile(
			path.join(locks, "slot-2.owner.json"),
			JSON.stringify({ pid: process.pid }),
		);
		const file = "b".repeat(64) + "-1700000000001.mp4";
		for (const slot of ["slot-1", "slot-2"]) {
			const folder = path.join(slots, slot, "preview-proxies");
			await fs.mkdir(folder, { recursive: true });
			await fs.writeFile(path.join(folder, file), "preview");
		}
		await expect(clearLegacySessions(profile)).rejects.toThrow("cleanup pending");
		expect(await fs.readdir(path.join(slots, "slot-1", "preview-proxies"))).toEqual([]);
		expect(await fs.readdir(path.join(slots, "slot-2", "preview-proxies"))).toEqual([file]);
	});
	it("falls back if the profile parent is readable by older builds", async () => {
		const { app } = await import("electron");
		const getPath = app.getPath;
		vi.spyOn(app, "getPath").mockImplementation((name) =>
			name === "temp" ? root : getPath(name),
		);
		await expect(open()).rejects.toThrow("No isolated preview directory");
		expect(await fs.readdir(profile)).toEqual([]);
	});

	it("never follows an unexpected cache directory symlink", async () => {
		await fs.symlink(root, directory, "junction");
		await expect(open()).rejects.toThrow("Invalid preview cache");
		expect((await fs.readdir(root)).sort()).toEqual(
			[path.basename(directory), "imported.mp4", "profile"].sort(),
		);
	});
});
