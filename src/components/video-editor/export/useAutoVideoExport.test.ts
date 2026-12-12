import { describe, expect, it, vi } from "vitest";

import {
	claimAutoVideoExportWithRetry,
	getAutoVideoSettleDelayMs,
	isReadyForAutoVideoClaim,
} from "./useAutoVideoExport";

const ready = {
	disabled: false,
	videoPath: "file:///recordings/recording-1.mp4",
	videoSourcePath: "/recordings/recording-1.mp4",
	loading: false,
	isPreviewReady: true,
	duration: 12,
	error: null,
	cursorTelemetrySourcePath: "/recordings/recording-1.mp4",
};

describe("isReadyForAutoVideoClaim", () => {
	it("is ready once the video and its cursor data have loaded", () => {
		expect(isReadyForAutoVideoClaim(ready)).toBe(true);
	});

	it.each([
		["smoke exports are running", { disabled: true }],
		["there is no video", { videoPath: null }],
		["the source path is unknown", { videoSourcePath: null }],
		["the video is still loading", { loading: true }],
		["the video failed to load", { error: "Could not load" }],
		["the preview is not ready", { isPreviewReady: false }],
		["the duration is unknown", { duration: 0 }],
		["cursor data has not loaded", { cursorTelemetrySourcePath: null }],
		["cursor data belongs to another video", { cursorTelemetrySourcePath: "/other.mp4" }],
	])("is not ready when %s", (_label, change) => {
		expect(isReadyForAutoVideoClaim({ ...ready, ...change })).toBe(false);
	});
});

describe("getAutoVideoSettleDelayMs", () => {
	it("waits briefly once zooms exist, longer while late cursor data may add some", () => {
		expect(getAutoVideoSettleDelayMs(2)).toBeLessThan(getAutoVideoSettleDelayMs(0));
		expect(getAutoVideoSettleDelayMs(0)).toBe(5_000);
	});
});

describe("claimAutoVideoExportWithRetry", () => {
	const request = { requestId: "r1", outputPath: "/out.mp4", quality: "good" as const };
	const noWait = () => Promise.resolve();

	it("returns the claim on the first answer", async () => {
		const claim = vi.fn().mockResolvedValue(request);
		await expect(
			claimAutoVideoExportWithRetry(claim, "/v.mp4", () => true, { wait: noWait }),
		).resolves.toEqual(request);
		expect(claim).toHaveBeenCalledTimes(1);
	});

	it("retries after a failed call or an empty answer", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const claim = vi
			.fn()
			.mockRejectedValueOnce(new Error("ipc failed"))
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(request);
		await expect(
			claimAutoVideoExportWithRetry(claim, "/v.mp4", () => true, { wait: noWait }),
		).resolves.toEqual(request);
		expect(claim).toHaveBeenCalledTimes(3);
		warn.mockRestore();
	});

	it("gives up after the last attempt without rejecting", async () => {
		const claim = vi.fn().mockResolvedValue(null);
		await expect(
			claimAutoVideoExportWithRetry(claim, "/v.mp4", () => true, {
				attempts: 3,
				wait: noWait,
			}),
		).resolves.toBeNull();
		expect(claim).toHaveBeenCalledTimes(3);
	});

	it("stops retrying once the editor has moved on", async () => {
		const claim = vi.fn().mockResolvedValue(null);
		await expect(
			claimAutoVideoExportWithRetry(claim, "/v.mp4", () => false, { wait: noWait }),
		).resolves.toBeNull();
		expect(claim).toHaveBeenCalledTimes(1);
	});
});
