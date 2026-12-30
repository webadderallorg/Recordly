import { describe, expect, it, vi } from "vitest";
import { RecordingFileWriter } from "./recordingFileWriter";

function setup() {
	const api = {
		openRecordingFileStream: vi.fn(async () => ({
			success: true,
			streamId: "1",
			path: "/partial.webm",
		})),
		appendRecordingFileStream: vi.fn(async () => ({ success: true })),
		closeRecordingFileStream: vi.fn(async () => ({ success: true, path: "/final.mp4" })),
		discardRecordingFileStream: vi.fn(async () => ({ success: true })),
	};
	const fail = vi.fn();
	return {
		api,
		fail,
		writer: new RecordingFileWriter(
			api,
			"recording-1-webcam.webm",
			"video/webm;codecs=h264",
			fail,
		),
	};
}
describe("recording chunk persistence", () => {
	it("opens one stream even when the first chunk races preparation", async () => {
		const { writer, api } = setup();
		const prepared = writer.prepare();
		writer.write(new Blob(["frame"]));
		expect(await prepared).toBe("1");
		await writer.finish();
		expect(api.openRecordingFileStream).toHaveBeenCalledOnce();
		expect(api.appendRecordingFileStream).toHaveBeenCalledOnce();
	});
	it("writes in recorder event order and finishes only after writes", async () => {
		const { api, writer } = setup();
		writer.write(new Blob(["a"]));
		writer.write(new Blob(["bc"]));
		expect(await writer.finish(100)).toEqual({ success: true, path: "/final.mp4" });
		expect(api.openRecordingFileStream).toHaveBeenCalledOnce();
		expect(
			api.appendRecordingFileStream.mock.calls.map((call) =>
				new TextDecoder().decode(call[1]),
			),
		).toEqual(["a", "bc"]);
		expect(api.closeRecordingFileStream).toHaveBeenCalledWith("1", 100);
	});
	it("reports disk failures with the path returned by close", async () => {
		const { api, writer, fail } = setup();
		api.appendRecordingFileStream.mockRejectedValueOnce(new Error("Disk full"));
		writer.write(new Blob(["a"]));
		const result = await writer.finish();
		expect(result.success).toBe(false);
		expect(result.path).toBe("/final.mp4");
		expect(result.message).toBe("Disk full Partial recording: /final.mp4");
		expect(fail).toHaveBeenCalledOnce();
	});
	it("explains a full disk and keeps the system code for error reports", async () => {
		const { api, writer, fail } = setup();
		api.appendRecordingFileStream.mockResolvedValueOnce({
			success: false,
			error: "Error: ENOSPC: no space left on device, write",
		} as never);
		writer.write(new Blob(["a"]));
		const result = await writer.finish();
		const message =
			"Recording stopped because the disk is full. Free up space before the next take. (ENOSPC)";
		expect(fail).toHaveBeenCalledExactlyOnceWith(message);
		expect(result.message).toBe(`${message} Partial recording: /final.mp4`);
	});
	it("explains a full disk that only surfaces when the file closes", async () => {
		const { api, writer, fail } = setup();
		api.closeRecordingFileStream.mockResolvedValueOnce({
			success: false,
			message: "Could not save the complete recording.",
			error: "Error: ENOSPC: no space left on device, fsync",
			path: "/partial.webm",
		} as never);
		writer.write(new Blob(["a"]));
		const result = await writer.finish();
		const message =
			"Recording stopped because the disk is full. Free up space before the next take. (ENOSPC)";
		expect(fail).toHaveBeenCalledExactlyOnceWith(message);
		expect(result).toMatchObject({
			success: false,
			message: `${message} Partial recording: /partial.webm`,
		});
	});
	it("keeps an earlier failure and adds a full disk found when the file closes", async () => {
		const { api, writer, fail } = setup();
		api.appendRecordingFileStream.mockRejectedValueOnce(new Error("Write stalled"));
		api.closeRecordingFileStream.mockResolvedValueOnce({
			success: false,
			error: "Error: ENOSPC: no space left on device, fsync",
			path: "/partial.webm",
		} as never);
		writer.write(new Blob(["a"]));
		const result = await writer.finish();
		expect(fail).toHaveBeenCalledExactlyOnceWith("Write stalled");
		expect(result.message).toBe(
			"Write stalled Recording stopped because the disk is full. Free up space before the next take. (ENOSPC) Partial recording: /partial.webm",
		);
	});
	it("keeps the disk-full error from a write still in flight when the backlog trips", async () => {
		const { api, writer, fail } = setup();
		let rejectWrite!: (error: Error) => void;
		api.appendRecordingFileStream.mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					rejectWrite = reject;
				}),
		);
		writer.write(new Blob(["a"]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.write(new Blob([new Uint8Array(32 * 1024 * 1024)]));
		const backlogMessage =
			"Recording storage cannot keep up. The partial recording will be preserved.";
		rejectWrite(new Error("ENOSPC: no space left on device, write"));

		await expect(writer.finish()).resolves.toMatchObject({
			success: false,
			message: `${backlogMessage} Recording stopped because the disk is full. Free up space before the next take. (ENOSPC) Partial recording: /final.mp4`,
		});
		expect(fail).toHaveBeenCalledExactlyOnceWith(backlogMessage);
	});
	it("reports file open failures instead of keeping an unbounded memory fallback", async () => {
		const { api, writer } = setup();
		api.openRecordingFileStream.mockRejectedValueOnce(new Error("No space"));
		writer.write(new Blob(["a"]));
		expect(await writer.finish()).toMatchObject({ success: false, message: "No space" });
		expect(api.appendRecordingFileStream).not.toHaveBeenCalled();
	});
	it("accepts a single large chunk on an empty queue and drains it in ordered bounded IPC writes", async () => {
		const { api, writer, fail } = setup();
		const slices = Array.from({ length: 9 }, (_, index) =>
			new Uint8Array((index === 8 ? 1 : 4) * 1024 * 1024).fill(index),
		);
		writer.write(new Blob(slices));
		await expect(writer.finish(100)).resolves.toEqual({ success: true, path: "/final.mp4" });
		expect(fail).not.toHaveBeenCalled();
		expect(api.openRecordingFileStream).toHaveBeenCalledOnce();
		expect(api.appendRecordingFileStream.mock.calls).toHaveLength(9);
		for (const [index, call] of api.appendRecordingFileStream.mock.calls.entries()) {
			const bytes = new Uint8Array(call[1]);
			expect(bytes.byteLength).toBe(slices[index].byteLength);
			expect(bytes[0]).toBe(index);
			expect(bytes.at(-1)).toBe(index);
		}
		expect(api.closeRecordingFileStream.mock.invocationCallOrder[0]).toBeGreaterThan(
			api.appendRecordingFileStream.mock.invocationCallOrder.at(-1)!,
		);
	});
	it("accepts a following byte while an allowed oversized chunk is still draining", async () => {
		const { api, writer, fail } = setup();
		let release!: () => void;
		api.appendRecordingFileStream.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ success: true });
				}),
		);
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024).fill(7)]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.write(new Blob(["z"]));
		const finished = writer.finish();
		release();
		await expect(finished).resolves.toEqual({ success: true, path: "/final.mp4" });
		expect(fail).not.toHaveBeenCalled();
		const payloads = api.appendRecordingFileStream.mock.calls.map(
			(call) => new Uint8Array(call[1]),
		);
		expect(payloads.map((bytes) => bytes.byteLength)).toEqual([
			...Array(8).fill(4 * 1024 * 1024),
			1024 * 1024,
			1,
		]);
		for (const bytes of payloads.slice(0, -1)) {
			expect(bytes[0]).toBe(7);
			expect(bytes.at(-1)).toBe(7);
		}
		expect(new TextDecoder().decode(payloads.at(-1))).toBe("z");
	});
	it.each([
		16, 33,
	])("bounds queued backlog while a %s MiB chunk is already stalled", async (sizeMiB) => {
		const { api, writer, fail } = setup();
		let release!: () => void;
		api.appendRecordingFileStream.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ success: true });
				}),
		);
		writer.write(new Blob([new Uint8Array(sizeMiB * 1024 * 1024)]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.write(new Blob([new Uint8Array((sizeMiB === 16 ? 16 : 32) * 1024 * 1024)]));
		expect(fail).not.toHaveBeenCalled();
		writer.write(new Blob(["x"]));
		writer.write(new Blob(["ignored after failure"]));
		expect(fail).toHaveBeenCalledOnce();
		const finished = writer.finish();
		expect(api.closeRecordingFileStream).not.toHaveBeenCalled();
		release();
		await expect(finished).resolves.toMatchObject({ success: false, path: "/final.mp4" });
		expect((await finished).message).toContain("Partial recording: /final.mp4");
		expect(api.appendRecordingFileStream).toHaveBeenCalledOnce();
		expect(api.closeRecordingFileStream).toHaveBeenCalledOnce();
	});
	it("does not admit a second oversized chunk while the first is pending", async () => {
		const { api, writer, fail } = setup();
		let release!: () => void;
		api.appendRecordingFileStream.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ success: true });
				}),
		);
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024)]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024)]));
		const finished = writer.finish();
		release();
		await expect(finished).resolves.toMatchObject({ success: false, path: "/final.mp4" });
		expect(fail).toHaveBeenCalledOnce();
		expect(api.appendRecordingFileStream).toHaveBeenCalledOnce();
	});
	it("restores the normal total-pending limit after the oversized chunk settles", async () => {
		const { api, writer, fail } = setup();
		let release!: () => void;
		let count = 0;
		api.appendRecordingFileStream.mockImplementation(async () => {
			count += 1;
			if (count === 10)
				await new Promise<void>((resolve) => {
					release = resolve;
				});
			return { success: true };
		});
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024)]));
		writer.write(new Blob([new Uint8Array(16 * 1024 * 1024)]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledTimes(10));
		writer.write(new Blob([new Uint8Array(16 * 1024 * 1024)]));
		expect(fail).not.toHaveBeenCalled();
		writer.write(new Blob(["x"]));
		const finished = writer.finish();
		release();
		await expect(finished).resolves.toMatchObject({ success: false, path: "/final.mp4" });
		expect(fail).toHaveBeenCalledOnce();
		expect(api.appendRecordingFileStream).toHaveBeenCalledTimes(10);
	});
	it("settles an oversized chunk and its queued byte after a storage failure without losing the partial path", async () => {
		const { api, writer, fail } = setup();
		api.appendRecordingFileStream.mockRejectedValueOnce(new Error("Disk full"));
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024)]));
		writer.write(new Blob(["z"]));
		await expect(writer.finish()).resolves.toMatchObject({
			success: false,
			path: "/final.mp4",
			message: "Disk full Partial recording: /final.mp4",
		});
		expect(fail).toHaveBeenCalledExactlyOnceWith("Disk full");
		expect(api.appendRecordingFileStream).toHaveBeenCalledOnce();
		expect(api.closeRecordingFileStream).toHaveBeenCalledOnce();
	});
	it("stops draining a large chunk and discards its stream when cancelled", async () => {
		const { api, writer, fail } = setup();
		let release!: () => void;
		api.appendRecordingFileStream.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ success: true });
				}),
		);
		writer.write(new Blob([new Uint8Array(33 * 1024 * 1024)]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.write(new Blob(["queued before cancel"]));
		writer.cancel();
		const finished = writer.finish();
		release();
		await expect(finished).resolves.toEqual({
			success: false,
			message: "Recording cancelled.",
		});
		expect(fail).not.toHaveBeenCalled();
		expect(api.appendRecordingFileStream).toHaveBeenCalledOnce();
		expect(api.discardRecordingFileStream).toHaveBeenCalledExactlyOnceWith("1");
		expect(api.closeRecordingFileStream).not.toHaveBeenCalled();
	});
	it("splits large recorder chunks into bounded IPC messages", async () => {
		const { api, writer } = setup();
		writer.write(new Blob([new Uint8Array(9 * 1024 * 1024)]));
		await writer.finish();
		expect(api.appendRecordingFileStream.mock.calls.map((call) => call[1].byteLength)).toEqual([
			4 * 1024 * 1024,
			4 * 1024 * 1024,
			1024 * 1024,
		]);
	});
	it("discards a cancelled writer without cancelling the next session", async () => {
		const { api, writer } = setup();
		writer.write(new Blob(["a"]));
		await writer.finish();
		const cancelled = new RecordingFileWriter(api, "recording-2.webm", "video/webm");
		cancelled.cancel();
		cancelled.write(new Blob(["ignored"]));
		await cancelled.discard();
		const next = new RecordingFileWriter(api, "recording-3.webm", "video/webm");
		next.write(new Blob(["next"]));
		expect((await next.finish()).success).toBe(true);
		expect(api.openRecordingFileStream).toHaveBeenCalledTimes(2);
	});
	it("propagates a rejected discard response and preserves identity for a later cleanup retry", async () => {
		const { api, writer } = setup();
		writer.write(new Blob(["private recording"]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		api.discardRecordingFileStream.mockResolvedValueOnce({
			success: false,
			error: "Cannot unlink",
		});
		await expect(writer.discard()).rejects.toThrow(
			"Cannot unlink Partial recording: /partial.webm",
		);
		expect(writer.isCancelled).toBe(true);
		await writer.discard();
		expect(api.discardRecordingFileStream).toHaveBeenCalledTimes(2);
	});
	it("returns a cancellation cleanup failure without rejecting and allows a later cleanup retry", async () => {
		const { api, writer } = setup();
		writer.write(new Blob(["private recording"]));
		await vi.waitFor(() => expect(api.appendRecordingFileStream).toHaveBeenCalledOnce());
		writer.cancel();
		api.discardRecordingFileStream.mockResolvedValueOnce({
			success: false,
			error: "Cannot unlink",
		});
		await expect(writer.finish()).resolves.toEqual({
			success: false,
			path: "/partial.webm",
			message: "Cannot unlink Partial recording: /partial.webm",
		});
		expect(api.closeRecordingFileStream).not.toHaveBeenCalled();
		await expect(writer.finish()).resolves.toEqual({
			success: false,
			message: "Recording cancelled.",
		});
		expect(api.discardRecordingFileStream).toHaveBeenCalledTimes(2);
		await writer.discard();
		expect(api.discardRecordingFileStream).toHaveBeenCalledTimes(2);
	});
});
