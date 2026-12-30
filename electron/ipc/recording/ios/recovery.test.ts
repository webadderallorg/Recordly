import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { allocateIOSSessionStorage, updateIOSJournal } from "./storage";
import { IOSRecoveryRegistry } from "./recovery";
vi.mock("electron", () => ({ app: { getPath: () => "/private/tmp", isPackaged: false } }));
const id = "3d594650-3436-4a5a-b6a7-5ff45ecf73d0";
const format = {
	codedWidth: 100,
	codedHeight: 200,
	displayWidth: 100,
	displayHeight: 200,
	codec: "h264",
	colorPrimaries: null,
	transferFunction: null,
	ycbcrMatrix: null,
	fullRange: null,
	transform: [1, 0, 0, 1, 0, 0] as const,
	observedFrameRate: 30,
	fingerprint: "format",
};
const roots: string[] = [];
async function fixture() {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ios-recovery-")));
	roots.push(root);
	const storage = await allocateIOSSessionStorage(root, id);
	await fs.writeFile(path.join(storage.directory, "source-video.mov"), "video");
	await updateIOSJournal(storage, { state: "recording", format, mode: "passthrough" });
	return { root, storage };
}
afterEach(async () => {
	await Promise.all(roots.splice(0).map((p) => fs.rm(p, { recursive: true, force: true })));
});
const inspectMedia = async () => ({
	decodable: true,
	duration: { value: "5000", timescale: 1000 },
	video: format,
});
it("does not inspect any session while disabled by default", async () => {
	const { root } = await fixture();
	const inspect = vi.fn(inspectMedia);
	expect(await new IOSRecoveryRegistry({ inspectMedia: inspect }).scan(root)).toEqual([]);
	expect(inspect).not.toHaveBeenCalled();
});
it("offers inspected video-only recovery when timing is lost and resolves only scanned UUIDs", async () => {
	const { root, storage } = await fixture();
	const registry = new IOSRecoveryRegistry({ inspectMedia }, true);
	const candidates = await registry.scan(root);
	expect(candidates).toEqual([
		{
			sessionId: id,
			status: "recoverable-video",
			durationMs: 5000,
			reasonCode: "TIMING_UNAVAILABLE",
		},
	]);
	expect(JSON.stringify(candidates)).not.toContain(root);
	await expect(registry.recover({ sessionId: "../evil", mode: "video-only" })).rejects.toThrow();
	await expect(registry.recover({ sessionId: id, mode: "with-audio" })).rejects.toThrow();
	const committed = await registry.recover({ sessionId: id, mode: "video-only" });
	expect(committed.captureMetadata.interrupted).toBe(true);
	expect(committed.videoPath).toBe(path.join(storage.directory, "source-video.mov"));
});
it("rejects invalid video, partial journal and directory symlinks; discard is explicit", async () => {
	const { root, storage } = await fixture();
	const registry = new IOSRecoveryRegistry(
		{
			inspectMedia: async () => ({
				decodable: false,
				duration: { value: "0", timescale: 1 },
			}),
		},
		true,
	);
	expect((await registry.scan(root))[0]?.status).toBe("unrecoverable");
	await registry.discard(id);
	await expect(fs.access(storage.directory)).rejects.toThrow();
	const fixture2 = await fixture();
	await fs.writeFile(fixture2.storage.journalPath, "{");
	expect(await registry.scan(fixture2.root)).toEqual([]);
});
async function checkpointFixture(missing = false) {
	const { root, storage } = await fixture();
	const nativeResult = {
		sessionId: id,
		mode: "passthrough",
		format,
		stopReason: "helper-exited",
		video: {
			relativeName: "source-video.mov",
			mediaKind: "video",
			firstHostTime: { value: "100", timescale: 1 },
			duration: { value: "5000", timescale: 1000 },
			sampleCount: 150,
			mediaFormat: { codec: "h264", width: 100, height: 200 },
		},
		timingFile: "native-timing.json",
	};
	if (missing) await fs.unlink(storage.journalPath);
	else await fs.writeFile(storage.journalPath, '{"state":');
	await fs.writeFile(
		path.join(storage.directory, "native-timing.json"),
		JSON.stringify({ result: nativeResult }),
	);
	const registry = new IOSRecoveryRegistry({ inspectMedia }, true);
	expect((await registry.scan(root))[0]?.status).toBe("recoverable-video");
	return { registry, storage, root };
}
it("discards a partial journal backed by a valid native checkpoint without recovery", async () => {
	const { registry, storage } = await checkpointFixture();
	await registry.discard(id);
	await expect(fs.stat(storage.directory)).rejects.toMatchObject({ code: "ENOENT" });
});
it("keeps partial sessions when the checkpoint is invalidated after discovery", async () => {
	const { registry, storage } = await checkpointFixture();
	await fs.writeFile(path.join(storage.directory, "native-timing.json"), "{}");
	await expect(registry.discard(id)).rejects.toThrow();
	expect((await fs.stat(storage.directory)).isDirectory()).toBe(true);
});
it("uses real helper checkpoint evidence to recover a partially written main journal", async () => {
	const { registry, storage } = await checkpointFixture();
	await registry.recover({ sessionId: id, mode: "video-only" });
	const journal = JSON.parse(await fs.readFile(storage.journalPath, "utf8"));
	expect(journal.nativeResult.video.sampleCount).toBe(150);
	expect(journal.state).toBe("committed");
});
it("never manufactures native host time or accepted counters for missing-timing recovery", async () => {
	const { root, storage } = await fixture();
	const registry = new IOSRecoveryRegistry({ inspectMedia }, true);
	await registry.scan(root);
	await registry.recover({ sessionId: id, mode: "video-only" });
	const journal = JSON.parse(await fs.readFile(storage.journalPath, "utf8"));
	expect(journal.nativeResult).toBeUndefined();
});
it("never inspects or registers an excluded active recording", async () => {
	const { root } = await fixture();
	const inspect = vi.fn(inspectMedia);
	const registry = new IOSRecoveryRegistry({ inspectMedia: inspect }, true);
	expect(await registry.scan(root, new Set([id]))).toEqual([]);
	expect(inspect).not.toHaveBeenCalled();
	await expect(registry.resolveDirectory(id)).rejects.toThrow("INVALID_RECOVERY_REQUEST");
	await expect(registry.discard(id)).rejects.toThrow("INVALID_RECOVERY_REQUEST");
});
it("reserves a session for discard before checking its directory and releases it on failure", async () => {
	const { root, storage } = await fixture();
	const registry = new IOSRecoveryRegistry({ inspectMedia }, true);
	await registry.scan(root);
	vi.spyOn(registry, "resolveDirectory").mockRejectedValueOnce(new Error("Unavailable"));
	const discard = registry.discard(id);
	await Promise.all([
		expect(registry.recover({ sessionId: id, mode: "video-only" })).rejects.toThrow(
			"RECOVERY_BUSY",
		),
		expect(registry.discard(id)).rejects.toThrow("RECOVERY_BUSY"),
		expect(discard).rejects.toThrow("Unavailable"),
	]);
	const recovery = registry.recover({ sessionId: id, mode: "video-only" });
	await expect(registry.discard(id)).rejects.toThrow("RECOVERY_BUSY");
	expect((await recovery).videoPath).toBe(path.join(storage.directory, "source-video.mov"));
});
it("does not register a stale scan that finishes after recovery commits", async () => {
	const { root, storage } = await fixture();
	const inspect = vi.fn(inspectMedia);
	const registry = new IOSRecoveryRegistry({ inspectMedia: inspect }, true);
	await registry.scan(root);

	let finishRecovery!: () => void;
	let finishScan!: () => void;
	inspect.mockImplementationOnce(async () => {
		await new Promise<void>((resolve) => {
			finishRecovery = resolve;
		});
		return inspectMedia();
	});
	const recovery = registry.recover({ sessionId: id, mode: "video-only" });
	await vi.waitFor(() => expect(finishRecovery).toBeDefined());
	inspect.mockImplementationOnce(async () => {
		await new Promise<void>((resolve) => {
			finishScan = resolve;
		});
		return inspectMedia();
	});
	const scan = registry.scan(root);
	await vi.waitFor(() => expect(finishScan).toBeDefined());
	finishRecovery();
	await recovery;
	finishScan();
	expect(await scan).toEqual([]);
	await expect(registry.discard(id)).rejects.toThrow("INVALID_RECOVERY_REQUEST");
	expect(await fs.readFile(path.join(storage.directory, "source-video.mov"), "utf8")).toBe(
		"video",
	);
});
it("rechecks the journal on discard when another registry committed the recording", async () => {
	const { root, storage } = await fixture();
	const registry = new IOSRecoveryRegistry({ inspectMedia }, true);
	await registry.scan(root);
	await updateIOSJournal(storage, { state: "committed", committedFile: "source-video.mov" });
	await expect(registry.discard(id)).rejects.toThrow("ALREADY_COMMITTED");
	expect(await fs.readFile(path.join(storage.directory, "source-video.mov"), "utf8")).toBe(
		"video",
	);
	expect(await registry.scan(root)).toEqual([]);
});

it("recovers a missing journal from the matching terminal checkpoint", async () => {
	const { registry, storage } = await checkpointFixture(true);
	await registry.recover({ sessionId: id, mode: "video-only" });
	expect(JSON.parse(await fs.readFile(storage.journalPath, "utf8")).state).toBe("committed");
});

it.each(["{}", "null"])("allows discard after a checkpoint reconstructs %s", async (damaged) => {
	const { registry, storage, root } = await checkpointFixture();
	await fs.writeFile(storage.journalPath, damaged);
	expect(await registry.scan(root)).toHaveLength(1);
	await registry.discard(id);
	await expect(fs.stat(storage.directory)).rejects.toMatchObject({ code: "ENOENT" });
});
it.each([
	{ state: "committed" },
	{ sessionId: "other" },
	{ version: 2 },
])("preserves an incompatible journal %j", async (journal) => {
	const { registry, storage, root } = await checkpointFixture();
	await fs.writeFile(storage.journalPath, JSON.stringify(journal));
	await expect(registry.discard(id)).rejects.toThrow();
	await expect(registry.recover({ sessionId: id, mode: "video-only" })).rejects.toThrow();
	expect(await registry.scan(root)).toEqual([]);
	expect(await fs.readFile(storage.journalPath, "utf8")).toBe(JSON.stringify(journal));
});
