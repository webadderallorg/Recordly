import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerVisionMaskHandlers } from "./visionMasks";

const mock = vi.hoisted(() => ({
	handle: vi.fn(),
	trusted: vi.fn(() => true),
	write: vi.fn(),
	output: "[]",
	approved: vi.fn(async (_candidate: string): Promise<string | null> => "/source.mp4"),
	hold: false,
	spawn: vi.fn(),
	stop: vi.fn(),
}));
vi.mock("electron", () => ({ app: { getPath: () => "/test" }, ipcMain: { handle: mock.handle } }));
vi.mock("../project/manager", () => ({ resolveApprovedLocalMediaPath: mock.approved }));
vi.mock("../state", () => ({
	currentProjectContextVersion: 0,
	approvedLocalReadPaths: new Set(["/source.mp4"]),
}));
vi.mock("../../trustedRenderer", () => ({ isTrustedRenderer: mock.trusted }));
vi.mock("../paths/binaries", () => ({
	resolveUnpackedAppPath: () => "source",
	ensureSwiftHelperBinary: async () => "helper",
}));
vi.mock("node:child_process", () => ({
	spawn: () => {
		mock.spawn();
		const stdout = new PassThrough();
		const stdin = new PassThrough();
		stdin.on("data", (bytes) => {
			mock.write(bytes.toString());
			if (!mock.hold) stdout.write(mock.output + "\n");
		});
		return Object.assign(new EventEmitter(), {
			stdin,
			stdout,
			kill: () => {
				mock.stop();
				stdout.end();
			},
		});
	},
}));
const platform = process.platform;

beforeEach(() => {
	Object.defineProperty(process, "platform", { value: "darwin" });
	vi.clearAllMocks();
	mock.hold = false;

	registerVisionMaskHandlers();
});
afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
});
const box = { x: 0.1, y: 0.25, width: 0.5, height: 0.1 };
const input = {
	path: "/link.mp4",
	startMs: 10,

	endMs: 190,
	crop: { x: 0, y: 0, width: 1, height: 1 },
	modes: ["sensitive"],
};
const text = { ...box, kind: "text", key: "a".repeat(64) };
const frames = [
	{ timeMs: 10, boxes: [text] },
	{ timeMs: 110, boxes: [] },
];
function handler(channel: string) {
	return mock.handle.mock.calls.find(([name]) => name === channel)![1];
}

it("only scans approved videos and rejects invalid modes, crops and spans before decoding", async () => {
	const scan = handler("scan-mask-regions");
	const event = { sender: new EventEmitter() };
	mock.trusted.mockReturnValueOnce(false);
	await expect(scan(event, input)).rejects.toThrow("Untrusted");
	for (const bad of [
		{ path: "relative.mp4" },
		{ modes: [] },
		{ modes: ["unknown"] },
		{ crop: { ...box, x: 1 } },
		{ startMs: 190 },
		{ endMs: Infinity },
		{ endMs: 5011 },
	]) {
		await expect(scan(event, { ...input, ...bad })).rejects.toThrow("Invalid");
	}
	expect(mock.approved).not.toHaveBeenCalled();
	for (const path of [null, "/image.jpg", "/revoked.mp4"]) {
		mock.approved.mockResolvedValueOnce(path);
		await expect(scan(event, input)).rejects.toThrow("Unapproved");
	}
	expect(mock.write).not.toHaveBeenCalled();
	expect(event.sender.eventNames()).toEqual([]);
});
it("requires every frame and only forwards coordinates, categories and optional OCR hashes", async () => {
	const scan = handler("scan-mask-regions");
	const sender = new EventEmitter();
	for (const invalid of [
		[],
		[frames[0]],
		[...frames].reverse(),
		[...frames, frames[1]],
		...[
			[{ ...text, width: 2 }],
			[{ ...text, key: "private text" }],
			[{ ...text, kind: "faces" }],
			Array(513).fill(text),
		].map((boxes) => [{ timeMs: 10, boxes }, frames[1]]),
	]) {
		mock.output = JSON.stringify(invalid);
		await expect(scan({ sender }, input)).rejects.toThrow("Incomplete");
	}
	mock.output = JSON.stringify([
		{ timeMs: 10, boxes: [{ ...text, raw: "private text" }] },
		frames[1],
	]);
	await expect(scan({ sender }, { ...input, unused: true })).resolves.toEqual(frames);
	expect(JSON.parse(mock.write.mock.lastCall![0])).toEqual({ ...input, path: "/source.mp4" });
	expect(sender.eventNames()).toEqual([]);
});
it("rejects the removed subjects mode before starting the helper", async () => {
	await expect(
		handler("scan-mask-regions")(
			{ sender: new EventEmitter() },
			{ ...input, modes: ["subjects"] },
		),
	).rejects.toThrow("Invalid Vision scan request");
	expect(mock.write).not.toHaveBeenCalled();
});
it("accepts all supported modes and the 50 samples of a full five-second chunk", async () => {
	const boxes = [
		{ ...box, kind: "faces" },
		{ ...box, kind: "text" },
	];
	const results = Array.from({ length: 50 }, (_, i) => ({ timeMs: 10 + i * 100, boxes }));
	mock.output = JSON.stringify(results);
	await expect(
		handler("scan-mask-regions")(
			{ sender: new EventEmitter() },
			{ ...input, endMs: 5010, modes: ["faces", "text", "sensitive"] },
		),
	).resolves.toEqual(results);
});
it("only the owning editor can cancel a running scan, and navigation releases it", async () => {
	const scan = handler("scan-mask-regions");
	const cancel = handler("cancel-mask-tracking");
	const sender = new EventEmitter();
	mock.hold = true;
	const pending = scan({ sender }, input);
	await vi.waitFor(() => expect(mock.write).toHaveBeenCalledOnce());
	cancel({ sender: new EventEmitter() });
	expect(mock.stop).not.toHaveBeenCalled();
	await expect(scan({ sender }, input)).rejects.toThrow("already scanning");
	cancel({ sender });
	await expect(pending).rejects.toThrow("canceled");
	expect(sender.eventNames()).toEqual([]);
	const next = scan({ sender }, input);
	sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
	await expect(next).rejects.toThrow();
	expect(mock.write).toHaveBeenCalledTimes(1);
	expect(sender.eventNames()).toEqual([]);
});

it("keeps one helper for contiguous batches and releases it after the final batch", async () => {
	const scan = handler("scan-mask-regions");
	const sender = new EventEmitter();
	mock.output = JSON.stringify(frames);
	await scan({ sender }, { ...input, more: true });
	expect(mock.stop).not.toHaveBeenCalled();
	await expect(scan({ sender: new EventEmitter() }, input)).rejects.toThrow("already scanning");
	mock.output = JSON.stringify([{ timeMs: 190, boxes: [] }]);
	await expect(scan({ sender }, { ...input, startMs: 190, endMs: 290 })).resolves.toEqual([
		{ timeMs: 190, boxes: [] },
	]);
	expect(mock.spawn).toHaveBeenCalledOnce();
	expect(mock.stop).toHaveBeenCalledOnce();
	expect(sender.eventNames()).toEqual([]);
});
it("closes the helper on cancellation between batches or a missing source interval", async () => {
	const scan = handler("scan-mask-regions");
	const sender = new EventEmitter();
	mock.output = JSON.stringify(frames);
	await scan({ sender }, { ...input, more: true });
	handler("cancel-mask-tracking")({ sender });
	expect(mock.stop).toHaveBeenCalledOnce();
	await scan({ sender }, { ...input, more: true });
	await expect(scan({ sender }, { ...input, startMs: 200, endMs: 300 })).rejects.toThrow("range");
	expect(mock.spawn).toHaveBeenCalledTimes(2);
	expect(mock.stop).toHaveBeenCalledTimes(2);
	expect(sender.eventNames()).toEqual([]);
});
