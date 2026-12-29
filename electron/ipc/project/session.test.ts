import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../constants", () => ({ RECORDING_SESSION_MANIFEST_SUFFIX: ".recordly-session.json" }));
vi.mock("../utils", () => ({
	normalizeVideoSourcePath: (value: string | null | undefined) => value || null,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
}));

import {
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
	expect(session).toMatchObject({ videoPath, webcamPath });
	expect(session).not.toHaveProperty("captureSourceKind");
});

it("removes the manifest when there is neither a webcam nor a capture kind", async () => {
	await persistRecordingSessionManifest({ videoPath, captureSourceKind: "screen" });
	await persistRecordingSessionManifest({ videoPath });

	await expect(fs.access(getRecordingSessionManifestPath(videoPath))).rejects.toThrow();
});

const temporaryDirectories: string[] = [];

async function createRecordingFixture() {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-blur-session-"));
	temporaryDirectories.push(directory);
	const videoPath = path.join(directory, "recording.mp4");
	const webcamPath = path.join(directory, "recording-webcam.webm");
	await Promise.all([fs.writeFile(videoPath, "video"), fs.writeFile(webcamPath, "webcam")]);
	return { videoPath, webcamPath };
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => fs.rm(directory, { recursive: true, force: true })),
	);
});

describe("recording session background blur", () => {
	it("round-trips the optional blur snapshot in a version-2 manifest", async () => {
		const { videoPath, webcamPath } = await createRecordingFixture();
		await persistRecordingSessionManifest({
			videoPath,
			webcamPath,
			timeOffsetMs: 25,
			webcamBackgroundBlur: { enabled: true, amount: 17 },
		});

		await expect(resolveRecordingSessionManifest(videoPath)).resolves.toMatchObject({
			videoPath,
			webcamPath,
			timeOffsetMs: 25,
			webcamBackgroundBlur: { enabled: true, amount: 17 },
		});
	});

	it("defaults old manifests to blur off", async () => {
		const { videoPath, webcamPath } = await createRecordingFixture();
		await fs.writeFile(
			getRecordingSessionManifestPath(videoPath),
			JSON.stringify({
				version: 2,
				videoFileName: path.basename(videoPath),
				webcamFileName: path.basename(webcamPath),
			}),
			"utf-8",
		);

		await expect(resolveRecordingSessionManifest(videoPath)).resolves.toMatchObject({
			webcamBackgroundBlur: { enabled: false, amount: 12 },
		});
	});
});

it("keeps a blur snapshot before a webcam file exists", async () => {
	const { videoPath } = await createRecordingFixture();
	const webcamBackgroundBlur = { enabled: true, amount: 15 };
	await persistRecordingSessionManifest({ videoPath, webcamPath: null, webcamBackgroundBlur });
	await expect(resolveRecordingSessionManifest(videoPath)).resolves.toMatchObject({
		webcamPath: null,
		webcamBackgroundBlur,
	});
});
