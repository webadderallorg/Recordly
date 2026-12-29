import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRecordingPreferencesStore } from "./recordingPreferencesStore";

vi.mock("electron", () => ({
	app: {
		getPath: () => "",
	},
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) =>
			fs.rm(directory, {
				recursive: true,
				force: true,
			}),
		),
	);
});

describe("recording preferences store", () => {
	it("preserves concurrent microphone and webcam preference updates", async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-preferences-"));
		temporaryDirectories.push(directory);
		const store = createRecordingPreferencesStore(path.join(directory, "recording.json"));

		await Promise.all([
			store.update({ microphoneEnabled: true }),
			store.update({ microphoneDeviceId: "preferred-mic" }),
			store.update({ webcamEnabled: true }),
			store.update({ webcamDeviceId: "preferred-camera" }),
			store.update({ floatingWebcamPreviewVisible: false }),
		]);

		await expect(store.read()).resolves.toEqual({
			microphoneEnabled: true,
			microphoneDeviceId: "preferred-mic",
			webcamEnabled: true,
			webcamDeviceId: "preferred-camera",
			floatingWebcamPreviewVisible: false,
		});
	});
});

it("defaults a missing file but reports invalid data without overwriting it", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-prefs-failure-"));
	temporaryDirectories.push(dir);
	const file = path.join(dir, "recording.json");
	const store = createRecordingPreferencesStore(file);
	await expect(store.read()).resolves.toEqual({});
	await fs.writeFile(file, "{");
	await expect(store.read()).rejects.toThrow();
	await expect(store.update({ microphoneEnabled: true })).rejects.toThrow();
	expect(await fs.readFile(file, "utf8")).toBe("{");
	await fs.writeFile(file, "{}");
	await expect(store.read()).resolves.toEqual({});
});
