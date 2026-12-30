import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../constants", () => ({ RECORDING_SESSION_MANIFEST_SUFFIX: ".recordly-session.json" }));
vi.mock("../utils", () => ({
	normalizeVideoSourcePath: (value: string | null | undefined) => value || null,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
}));

import {
	attachIOSWebcam,
	getRecordingSessionManifestPath,
	persistRecordingSessionManifest,
	resolveRecordingSession,
	resolveRecordingSessionManifest,
} from "./session";

let directory: string;
let videoPath: string;
beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-session-"));
	videoPath = path.join(directory, "recording-1.mp4");
	await fs.writeFile(videoPath, "");
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

it("restores the capture kind of a reopened recording without a webcam", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "window" });

	await expect(resolveRecordingSession(videoPath)).resolves.toMatchObject({
		videoPath,
		webcamPath: null,
		captureSourceKind: "window",
	});
});

it("keeps older manifests without a capture kind readable", async () => {
	const webcamPath = path.join(directory, "recording-1-webcam.mp4");
	await fs.writeFile(webcamPath, "");
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({
			version: 2,
			videoFileName: "recording-1.mp4",
			webcamFileName: "recording-1-webcam.mp4",
		}),
	);

	const session = await resolveRecordingSession(videoPath);
	expect(session).toMatchObject({ videoPath, webcamPath: await fs.realpath(webcamPath) });
	expect(session).not.toHaveProperty("captureSourceKind");
});

it("removes the manifest when there is neither a webcam nor a capture kind", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "screen" });
	await persistRecordingSessionManifest({ videoPath });

	await expect(fs.access(getRecordingSessionManifestPath(videoPath))).rejects.toThrow();
});

const roots: string[] = [];
const metadata = {
	version: 1 as const,
	sourceKind: "ios-device" as const,
	mode: "passthrough" as const,
	format: {
		codedWidth: 1920,
		codedHeight: 1080,
		displayWidth: 1080,
		displayHeight: 1920,
		codec: "h264",
		colorPrimaries: null,
		transferFunction: null,
		ycbcrMatrix: null,
		fullRange: null,
		transform: [0, 1, -1, 0, 1080, 0] as const,
		observedFrameRate: 30,
		fingerprint: "format1",
	},
	deviceAudioRecorded: false,
	narrationRecorded: false,
	stopReason: "user-stop",
	interrupted: false,
};
async function fixture() {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ios-session-"));
	roots.push(dir);
	const videoPath = path.join(dir, "source-video.mov");
	await fs.writeFile(videoPath, "fixture");
	return {
		videoPath,
		webcamPath: null,
		captureMetadata: metadata,
		hideOverlayCursorByDefault: true,
	};
}
afterEach(async () => {
	await Promise.all(roots.splice(0).map((p) => fs.rm(p, { recursive: true, force: true })));
});
it("keeps device metadata without a webcam", async () => {
	const session = await fixture();
	await persistRecordingSessionManifest(session);
	const result = await resolveRecordingSessionManifest(session.videoPath);
	expect(result?.captureMetadata).toEqual(metadata);
	expect(result?.hideOverlayCursorByDefault).toBe(true);
	expect(result?.webcamPath).toBeNull();
});
it.skipIf(process.platform === "win32")(
	"rejects an iOS commit if syncing the renamed manifest directory fails and allows retry",
	async () => {
		const session = await fixture();
		const parent = path.dirname(session.videoPath);
		const handle = await fs.open(parent, "r");
		const failure = new Error("directory sync failed");
		vi.spyOn(handle, "sync").mockRejectedValueOnce(failure);
		const open = vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
		const write = vi.spyOn(fs, "writeFile");
		try {
			await expect(persistRecordingSessionManifest(session)).rejects.toBe(failure);
			expect(open).toHaveBeenCalledWith(parent, "r");
			expect(write).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(String),
				expect.objectContaining({ flush: true }),
			);
			expect(handle.fd).toBe(-1);
			await expect(resolveRecordingSessionManifest(session.videoPath)).resolves.toMatchObject(
				{
					captureMetadata: metadata,
				},
			);
			expect((await fs.readdir(parent)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
		} finally {
			open.mockRestore();
			write.mockRestore();
			await handle.close();
		}
		await expect(persistRecordingSessionManifest(session)).resolves.toBeUndefined();
	},
);
it("ignores malformed optional provenance and rejects linked traversal or symlinks", async () => {
	const session = await fixture();
	const manifest = getRecordingSessionManifestPath(session.videoPath);
	await fs.writeFile(
		manifest,
		JSON.stringify({
			version: 3,
			videoFileName: "source-video.mov",
			webcamFileName: "../outside.mov",
			captureMetadata: { sourceKind: "ios-device", secret: "x" },
		}),
	);
	const result = await resolveRecordingSessionManifest(session.videoPath);
	expect(result?.webcamPath).toBeNull();
	expect(result?.captureMetadata).toBeUndefined();
	const outside = await fixture();
	await fs.symlink(outside.videoPath, path.join(path.dirname(session.videoPath), "webcam.mov"));
	await fs.writeFile(
		manifest,
		JSON.stringify({
			version: 2,
			videoFileName: "source-video.mov",
			webcamFileName: "webcam.mov",
		}),
	);
	expect((await resolveRecordingSessionManifest(session.videoPath))?.webcamPath).toBeNull();
});
it.each([1, 2])("reads legacy manifest v%s", async (version) => {
	const s = await fixture();
	await fs.writeFile(
		getRecordingSessionManifestPath(s.videoPath),
		JSON.stringify({ version, videoFileName: "source-video.mov", timeOffsetMs: 12 }),
	);
	expect((await resolveRecordingSessionManifest(s.videoPath))?.timeOffsetMs).toBe(12);
});

it.each([1, 2])("preserves offsets in v%s manifests without a video filename", async (version) => {
	await fs.writeFile(
		getRecordingSessionManifestPath(videoPath),
		JSON.stringify({ version, timeOffsetMs: 200 }),
	);
	expect((await resolveRecordingSession(videoPath))?.timeOffsetMs).toBe(200);
});

it.each([
	{ version: 2, videoFileName: "different.mp4" },
	{ version: 3 },
])("rejects an unbound manifest %j", async (manifest) => {
	await fs.writeFile(getRecordingSessionManifestPath(videoPath), JSON.stringify(manifest));
	expect(await resolveRecordingSessionManifest(videoPath)).toBeNull();
});

it("does not follow a webcam symlink during automatic discovery", async () => {
	await fs.symlink(videoPath, path.join(directory, "recording-1-webcam.mp4"));
	expect((await resolveRecordingSession(videoPath))?.webcamPath).toBeNull();
});

async function lateWebcam(videoName = "recording.mov") {
	const sessionId = "12345678-1234-4123-8123-123456789abc";
	const dir = path.join(await fs.realpath(directory), `ios-${sessionId}`);
	await fs.mkdir(dir);
	const videoPath = path.join(dir, videoName);
	await fs.writeFile(videoPath, "video");
	await persistRecordingSessionManifest({ videoPath, captureMetadata: metadata });
	const fileName = `ios-${sessionId}-webcam.mp4`;
	const webcamPath = path.join(dir, fileName);
	await fs.writeFile(webcamPath, "webcam");
	await fs.writeFile(
		path.join(dir, "webcam.json"),
		JSON.stringify({ sessionId, fileName, timeOffsetMs: 252 }),
	);
	return { videoPath, webcamPath };
}

it.each([
	"recording.mov",
	"source-video.mov",
])("restores the delayed webcam and offset on reopening %s", async (name) => {
	const take = await lateWebcam(name);
	expect(await resolveRecordingSession(take.videoPath)).toMatchObject({
		...take,
		timeOffsetMs: 252,
		captureMetadata: metadata,
	});
});

it("keeps an explicit webcam and ignores iOS sidecars for desktop captures", async () => {
	const { videoPath } = await lateWebcam();
	const webcamPath = path.join(path.dirname(videoPath), "replacement.mov");
	await fs.writeFile(webcamPath, "other");
	await persistRecordingSessionManifest({
		videoPath,
		captureMetadata: metadata,
		webcamPath,
		timeOffsetMs: 11,
	});
	expect(await resolveRecordingSession(videoPath)).toMatchObject({
		webcamPath,
		timeOffsetMs: 11,
	});
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "screen" });
	expect(await resolveRecordingSession(videoPath)).toMatchObject({
		webcamPath: null,
		timeOffsetMs: 0,
	});
});

it("does not follow an iOS webcam symlink or apply its offset", async () => {
	const take = await lateWebcam();
	await fs.unlink(take.webcamPath);
	await fs.symlink(videoPath, take.webcamPath);
	expect(await resolveRecordingSession(take.videoPath)).toMatchObject({
		webcamPath: null,
		timeOffsetMs: 0,
		captureMetadata: metadata,
	});
});

it("restores a validated remux after quit interrupted the webcam sidecar update", async () => {
	const take = await lateWebcam();
	const sidecar = path.join(path.dirname(take.videoPath), "webcam.json");
	const claim = JSON.parse(await fs.readFile(sidecar, "utf8"));
	await fs.writeFile(
		sidecar,
		JSON.stringify({
			...claim,
			fileName: claim.fileName.replace(/\.mp4$/, ".webm"),
			pending: true,
		}),
	);
	const validateRecordedVideo = vi.fn().mockResolvedValue(undefined);
	vi.doMock("../recording/diagnostics", () => ({ validateRecordedVideo }));
	try {
		expect(await resolveRecordingSession(take.videoPath)).toMatchObject({
			...take,
			timeOffsetMs: 252,
		});
		expect(validateRecordedVideo).toHaveBeenCalledWith(take.webcamPath);
	} finally {
		vi.doUnmock("../recording/diagnostics");
	}
});

it("does not restore a removed phone webcam on reopen or a delayed save", async () => {
	const take = await lateWebcam();
	const saved = { webcamPath: take.webcamPath, timeOffsetMs: 252 };
	expect(await attachIOSWebcam(take.videoPath, saved)).toBe(true);
	const removal = persistRecordingSessionManifest({
		videoPath: take.videoPath,
		captureMetadata: metadata,
		webcamPath: null,
	});
	const late = attachIOSWebcam(take.videoPath, saved);
	await removal;
	expect(await late).toBe(false);
	expect(await resolveRecordingSession(take.videoPath)).toMatchObject({
		webcamPath: null,
		webcamRemoved: true,
		timeOffsetMs: 0,
	});
	await persistRecordingSessionManifest({ ...take, captureMetadata: metadata });
	expect((await resolveRecordingSession(take.videoPath))?.webcamPath).toBe(take.webcamPath);
});
