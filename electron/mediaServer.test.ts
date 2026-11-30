import fs from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREVIEW_LOAD_QUERY } from "../src/shared/previewDiagnostics";

describe("media server path policy", () => {
	let server: Server | undefined;
	let tempRoot: string;
	let appDataPath: string;
	let userDataPath: string;
	let tempPath: string;
	let appPath: string;

	beforeEach(async () => {
		tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-media-server-"));
		appDataPath = path.join(tempRoot, "AppData");
		userDataPath = path.join(tempRoot, "UserData");
		tempPath = path.join(tempRoot, "Temp");
		appPath = path.join(tempRoot, "App");

		await Promise.all(
			[appDataPath, userDataPath, tempPath, appPath].map((dirPath) =>
				fs.mkdir(dirPath, { recursive: true }),
			),
		);

		vi.resetModules();
		vi.doMock("electron", () => ({
			app: {
				isPackaged: false,
				getAppPath: () => appPath,
				getPath: (name: string) => {
					if (name === "appData") return appDataPath;
					if (name === "userData") return userDataPath;
					if (name === "temp") return tempPath;
					return tempRoot;
				},
				setPath: () => undefined,
			},
		}));
	});

	afterEach(async () => {
		if (server) {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server!.close(() => resolve()));
			server = undefined;
		}
		vi.unstubAllEnvs();
		vi.resetModules();
		vi.doUnmock("electron");
		vi.doUnmock("./mediaPreviewProbe");
		if (tempRoot) {
			await fs.rm(tempRoot, { recursive: true, force: true });
		}
	});

	it("rejects existing media files outside the session directories until they are approved", async () => {
		const downloadsPath = path.join(tempRoot, "Downloads");
		const videoPath = path.join(downloadsPath, "personal-video.mp4");
		await fs.mkdir(downloadsPath, { recursive: true });
		await fs.writeFile(videoPath, "test-video");

		const { isAllowedMediaPath } = await import("./mediaServer");
		const { rememberApprovedLocalReadPath } = await import("./ipc/project/manager");

		expect(isAllowedMediaPath(videoPath)).toBe(false);

		await rememberApprovedLocalReadPath(videoPath);

		expect(isAllowedMediaPath(videoPath)).toBe(true);
	});

	it("requires a per-file capability and trusted origin while preserving range playback", async () => {
		vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5173/");
		const first = path.join(tempRoot, "recording.mp4");
		const second = path.join(tempRoot, "second.mp4");
		await Promise.all([fs.writeFile(first, "test-video"), fs.writeFile(second, "other-video")]);
		const { approvedLocalReadPaths } = await import("./ipc/state");
		approvedLocalReadPaths.add(await fs.realpath(first));
		approvedLocalReadPaths.add(await fs.realpath(second));
		const { createMediaServer, buildMediaUrl } = await import("./mediaServer");
		server = createMediaServer();
		await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing TCP address");
		const mediaUrl = buildMediaUrl(`http://127.0.0.1:${address.port}`, first);
		const noToken = new URL(mediaUrl);
		noToken.searchParams.delete("token");
		expect((await fetch(noToken)).status).toBe(403);
		const tampered = new URL(mediaUrl);
		tampered.searchParams.set("path", second);
		expect((await fetch(tampered)).status).toBe(403);
		expect(
			(await fetch(mediaUrl, { headers: { Origin: "https://attacker.example" } })).status,
		).toBe(403);
		expect((await fetch(mediaUrl, { method: "POST" })).status).toBe(405);
		const range = await fetch(mediaUrl, {
			headers: { Origin: "http://localhost:5173", Range: "bytes=0-3" },
		});
		expect(range.status).toBe(206);
		expect(range.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
		expect(range.headers.get("content-range")).toBe("bytes 0-3/10");
		expect(await range.text()).toBe("test");
		const fallback = await fetch(mediaUrl, { headers: { Origin: "null" } });
		expect(fallback.status).toBe(200);
		expect(fallback.headers.get("access-control-allow-origin")).toBe("null");
		expect((await fetch(noToken, { headers: { Origin: "null" } })).status).toBe(403);
		const head = await fetch(mediaUrl, { method: "HEAD" });
		expect(head.status).toBe(200);
		expect(head.headers.get("content-length")).toBe("10");
		expect(await head.text()).toBe("");
		const preflight = await fetch(mediaUrl, {
			method: "OPTIONS",
			headers: { Origin: "http://localhost:5173" },
		});
		expect(preflight.status).toBe(204);
	});

	it("rejects missing media files outside the allowed directories", async () => {
		const missingPath = path.join(tempRoot, "Downloads", "missing.mp4");
		const { isAllowedMediaPath } = await import("./mediaServer");

		expect(isAllowedMediaPath(missingPath)).toBe(false);
	});

	it("correlates local replies and a file probe to exactly one preview load", async () => {
		vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5173/");
		const filePath = path.join(tempRoot, "private-recording.mp4");
		await fs.copyFile("tests/ui/fixtures/preview.mp4", filePath);
		const canonical = await fs.realpath(filePath);
		const { approvedLocalReadPaths } = await import("./ipc/state");
		approvedLocalReadPaths.add(canonical);
		const { createMediaServer, buildMediaUrl, inspectMediaPreview } = await import(
			"./mediaServer"
		);
		server = createMediaServer();
		await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing TCP address");
		const baseUrl = `http://127.0.0.1:${address.port}`;
		const first = new URL(buildMediaUrl(baseUrl, canonical));
		first.searchParams.set(PREVIEW_LOAD_QUERY, "0123456789abcdef");
		const retry = new URL(first);
		retry.searchParams.set(PREVIEW_LOAD_QUERY, "1111111111111111");
		expect(
			(await fetch(first, { headers: { Origin: "https://example.invalid" } })).status,
		).toBe(403);
		expect((await fetch(first, { headers: { Range: "bytes=999999999-" } })).status).toBe(416);
		const response = await fetch(retry, { headers: { Range: "bytes=0-63" } });
		expect(response.status).toBe(206);
		expect((await response.arrayBuffer()).byteLength).toBe(64);
		const originalEvidence = await inspectMediaPreview(baseUrl, first.href);
		expect(originalEvidence?.requests).toMatchObject([
			{ status: 403, outcome: "origin-denied" },
			{ status: 416, outcome: "range-unsatisfiable", contentType: "video/mp4" },
		]);
		const retryEvidence = await inspectMediaPreview(baseUrl, retry.href);
		expect(retryEvidence?.requests).toMatchObject([
			{
				status: 206,
				outcome: "partial",
				completion: "finished",
				contentStart: 0,
				contentEnd: 63,
			},
		]);
		expect(retryEvidence?.file).toMatchObject({
			status: "parsed",
			contentType: "video/mp4",
			video: { codec: "h264" },
		});
		expect(await inspectMediaPreview(null, pathToFileURL(canonical).href)).toMatchObject({
			requests: [],
			file: { status: "parsed", video: { codec: "h264" } },
		});
		const privatePath = path.join(tempRoot, "other.mp4");
		await fs.copyFile(canonical, privatePath);
		expect(await inspectMediaPreview(null, pathToFileURL(privatePath).href)).toEqual({
			requests: [],
			file: { status: "skipped", reason: "path-not-approved" },
		});
		const aliasPath = path.join(tempRoot, "alias.mp4");
		await fs.symlink(canonical, aliasPath);
		const alias = new URL(buildMediaUrl(baseUrl, aliasPath));
		alias.searchParams.set(PREVIEW_LOAD_QUERY, "2222222222222222");
		expect((await inspectMediaPreview(baseUrl, alias.href))?.file).toMatchObject({
			status: "parsed",
			video: { codec: "h264" },
		});
		expect(JSON.stringify(retryEvidence)).not.toContain("private-recording");
		const invalid = new URL(retry);
		invalid.searchParams.delete("token");
		expect(await inspectMediaPreview(baseUrl, invalid.href)).toBeNull();
		expect(await inspectMediaPreview("http://localhost:5173", retry.href)).toBeNull();

		await fs.writeFile(canonical, "damaged container");
		expect((await inspectMediaPreview(baseUrl, retry.href))?.file).toMatchObject({
			status: "failed",
			reason: "missing-movie-box",
		});
		await fs.unlink(canonical);
		expect((await fetch(retry)).status).toBe(403);
		expect(await inspectMediaPreview(baseUrl, retry.href)).toMatchObject({
			requests: [
				expect.anything(),
				{ status: 403, outcome: "path-resolution-failed", fileSystemCode: "ENOENT" },
			],
			file: { status: "unavailable", reason: "ENOENT" },
		});
	});

	it("keeps the HTTP outcome when the file probe stalls", async () => {
		const stalled = vi.fn((_path: string, _signal: AbortSignal) => new Promise(() => {}));
		vi.doMock("./mediaPreviewProbe", () => ({ probePreviewFile: stalled }));
		const filePath = path.join(tempRoot, "stalled.mp4");
		await fs.writeFile(filePath, "test media");
		const canonical = await fs.realpath(filePath);
		const { approvedLocalReadPaths } = await import("./ipc/state");
		approvedLocalReadPaths.add(canonical);
		const { createMediaServer, buildMediaUrl, inspectMediaPreview } = await import(
			"./mediaServer"
		);
		server = createMediaServer();
		await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing TCP address");
		const baseUrl = `http://127.0.0.1:${address.port}`;
		const url = new URL(buildMediaUrl(baseUrl, canonical));
		url.searchParams.set(PREVIEW_LOAD_QUERY, "0123456789abcdef");
		expect((await fetch(url, { method: "HEAD" })).status).toBe(200);

		expect(await inspectMediaPreview(baseUrl, url.href)).toMatchObject({
			requests: [{ status: 200, outcome: "full", completion: "finished" }],
			file: { status: "timed-out" },
		});
		expect(stalled.mock.calls[0]?.[1].aborted).toBe(true);
	});
});

describe("resolveHttpByteRange", () => {
	it("rejects malformed and multi-range headers", async () => {
		const { resolveHttpByteRange } = await import("./mediaServer");

		expect(resolveHttpByteRange("bytes=0-1,2-3", 100)).toBeNull();
		expect(resolveHttpByteRange("bytes=0-1foo", 100)).toBeNull();
	});

	it("clamps oversized explicit end offsets to EOF", async () => {
		const { resolveHttpByteRange } = await import("./mediaServer");

		expect(resolveHttpByteRange("bytes=0-9999999999", 3_221_225_472)).toEqual({
			start: 0,
			end: 3_221_225_471,
		});
	});

	it("rejects ranges that start beyond EOF", async () => {
		const { resolveHttpByteRange } = await import("./mediaServer");

		expect(resolveHttpByteRange("bytes=500-999", 500)).toBeNull();
	});

	it("preserves suffix range semantics", async () => {
		const { resolveHttpByteRange } = await import("./mediaServer");

		expect(resolveHttpByteRange("bytes=-500", 1_000)).toEqual({
			start: 500,
			end: 999,
		});
	});

	it("matches byte range units case-insensitively", async () => {
		const { resolveHttpByteRange } = await import("./mediaServer");

		expect(resolveHttpByteRange("Bytes=0-3", 10)).toEqual({
			start: 0,
			end: 3,
		});
		expect(resolveHttpByteRange("BYTES=-4", 10)).toEqual({
			start: 6,
			end: 9,
		});
	});
});
