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

it.each([
	Buffer.from("{"),
	Buffer.from("[]"),
	Buffer.from([0xff, 0xfe, 0x00]),
])("backs up corrupt bytes before recovering on save", async (bytes) => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-prefs-corrupt-"));
	temporaryDirectories.push(dir);
	const file = path.join(dir, "recording.json");
	const store = createRecordingPreferencesStore(file);
	await expect(store.read()).resolves.toEqual({});
	await fs.writeFile(file, bytes);
	await expect(store.read()).rejects.toThrow();
	expect(await fs.readFile(file)).toEqual(bytes);
	await Promise.all([
		store.update({ microphoneEnabled: true }),
		store.update({ webcamEnabled: true }),
	]);
	expect(await store.read()).toEqual({ microphoneEnabled: true, webcamEnabled: true });
	const backups = (await fs.readdir(dir)).filter((name) => name.endsWith(".corrupt"));
	expect(backups).toHaveLength(1);
	expect(await fs.readFile(path.join(dir, backups[0]))).toEqual(bytes);
});

it("preserves the original if backup fails and propagates filesystem read errors", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-prefs-failure-"));
	temporaryDirectories.push(dir);
	const file = path.join(dir, "recording.json");
	const store = createRecordingPreferencesStore(file);
	await fs.writeFile(file, "{");
	const write = vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("disk full"));
	try {
		await expect(store.update({ microphoneEnabled: true })).rejects.toThrow("disk full");
	} finally {
		write.mockRestore();
	}
	expect(await fs.readFile(file, "utf8")).toBe("{");
	const read = vi
		.spyOn(fs, "readFile")
		.mockRejectedValueOnce(Object.assign(new Error("access denied"), { code: "EACCES" }));
	try {
		await expect(store.update({ webcamEnabled: true })).rejects.toThrow("access denied");
	} finally {
		read.mockRestore();
	}
	expect(await fs.readFile(file, "utf8")).toBe("{");
	expect(await fs.readdir(dir)).toEqual(["recording.json"]);
});
