import { afterEach, describe, expect, it, vi } from "vitest";
import {
	preparePreviewProxy,
	previewMatchesSource,
	previewProxyFailureDetails,
} from "./proxyMedia";
import type { ProxyJob } from "./transcode";

describe("preview proxy compatibility", () => {
	it("accepts a downscaled source with the same time and display aspect", () => {
		const original = { width: 3840, height: 2160, duration: 7200 };
		expect(previewMatchesSource(original, { width: 1280, height: 720, duration: 7200 })).toBe(
			true,
		);
	});

	it("allows an uneven source size to round to codec-safe dimensions", () => {
		expect(
			previewMatchesSource(
				{ width: 1217, height: 1951, duration: 17.73 },
				{ width: 448, height: 720, duration: 17.75 },
			),
		).toBe(true);
	});

	it("does not accept drift, truncation or a different display aspect", () => {
		const original = { width: 1920, height: 1080, duration: 900 };
		expect(previewMatchesSource(original, { width: 1280, height: 720, duration: 899.8 })).toBe(
			false,
		);
		expect(previewMatchesSource(original, { width: 720, height: 720, duration: 900 })).toBe(
			false,
		);
	});
});

describe("HDR preview fallback", () => {
	afterEach(() => vi.unstubAllGlobals());

	function stubPreparation(workerError: string, retry?: (job: ProxyJob) => void) {
		vi.stubGlobal(
			"Worker",
			class {
				onmessage!: (event: { data: unknown }) => void;
				postMessage(job: ProxyJob) {
					if (job.toneMapHdr && retry) {
						retry(job);
						this.onmessage({
							data: {
								type: "done",
								metadata: { width: 1920, height: 1080, duration: 1.5 },
							},
						});
						return;
					}
					this.onmessage({
						data: { type: "error", name: workerError, message: "private media error" },
					});
				}
				terminate() {}
			},
		);
		const media = Object.assign(new EventTarget(), {
			videoWidth: 1280,
			videoHeight: 720,
			duration: 1.5,
			removeAttribute() {},
			load() {},
		});
		Object.defineProperty(media, "src", {
			set: () => queueMicrotask(() => media.dispatchEvent(new Event("loadedmetadata"))),
		});
		vi.stubGlobal("document", { createElement: () => media });
		return {
			openPreviewProxy: vi.fn().mockResolvedValue({ id: "job", sourceUrl: "http://source" }),
			releasePreviewProxy: vi.fn().mockResolvedValue(undefined),
			finishPreviewProxy: vi.fn().mockResolvedValue({ url: "http://proxy" }),
			writePreviewProxy: vi.fn(),
			transcodeNativePreviewProxy: vi.fn().mockResolvedValue({ backend: "ffmpeg-cpu" }),
		};
	}

	it.each([
		true,
		false,
	])("releases a mismatched proxy after validation (cached=%s)", async (cached) => {
		const bridge = stubPreparation("PreviewProxyHdrError");
		if (cached)
			bridge.openPreviewProxy.mockResolvedValue({
				id: "job",
				sourceUrl: "http://source",
				url: "http://proxy",
			});
		await expect(
			preparePreviewProxy({
				bridge,
				path: "/source.webm",
				sourceInfo: { width: 1920, height: 1080, duration: 10 },
				signal: new AbortController().signal,
			}),
		).rejects.toMatchObject({ stage: "validate" });
		expect(bridge.releasePreviewProxy).toHaveBeenCalledExactlyOnceWith("job");
	});

	it("tone maps only an explicit HDR rejection and commits once", async () => {
		const bridge = stubPreparation("PreviewProxyHdrError");
		await expect(
			preparePreviewProxy({
				bridge,
				path: "/source.webm",
				signal: new AbortController().signal,
			}),
		).resolves.toEqual({ url: "http://proxy", id: "job" });
		expect(bridge.openPreviewProxy).toHaveBeenCalledExactlyOnceWith(
			"/source.webm",
			false,
			"1440p",
		);
		expect(bridge.transcodeNativePreviewProxy).toHaveBeenCalledExactlyOnceWith("job");
		expect(bridge.finishPreviewProxy).toHaveBeenCalledExactlyOnceWith("job", true);
		expect(bridge.writePreviewProxy).not.toHaveBeenCalled();
	});

	it("retries HDR with WebCodecs in a fresh writer after a native decode failure", async () => {
		const retry = vi.fn(({ target }: ProxyJob) => {
			const writer = target.getWriter();
			void writer.write({ type: "write", data: new Uint8Array([5]), position: 0 });
			void writer.close();
		});
		const bridge = stubPreparation("PreviewProxyHdrError", retry);
		bridge.openPreviewProxy
			.mockResolvedValueOnce({ id: "native", sourceUrl: "http://source" })
			.mockResolvedValueOnce({ id: "retry", sourceUrl: "http://renewed" });
		bridge.transcodeNativePreviewProxy.mockRejectedValueOnce(new Error("Decoder unavailable"));
		const onBackend = vi.fn();
		await expect(
			preparePreviewProxy({
				bridge,
				path: "/source.webm",
				profile: "540p",
				signal: new AbortController().signal,
				onBackend,
			}),
		).resolves.toEqual({ url: "http://proxy", id: "retry" });
		expect(bridge.finishPreviewProxy.mock.calls).toEqual([
			["native", false],
			["retry", true],
		]);
		expect(bridge.openPreviewProxy.mock.calls).toEqual([
			["/source.webm", false, "540p"],
			["/source.webm", true, "540p"],
		]);
		expect(retry).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				source: "http://renewed",
				toneMapHdr: true,
				profile: "540p",
			}),
		);
		expect(bridge.writePreviewProxy).toHaveBeenCalledExactlyOnceWith(
			"retry",
			0,
			new Uint8Array([5]),
		);
		expect(onBackend).toHaveBeenCalledExactlyOnceWith({
			backend: "mediabunny-hdr",
			fallback: "native-failed",
		});
	});

	it("discards both failed attempts without looping or logging native errors", async () => {
		const bridge = stubPreparation("PreviewProxyHdrError");
		bridge.openPreviewProxy.mockResolvedValueOnce({ id: "failed", sourceUrl: "http://source" });
		bridge.transcodeNativePreviewProxy.mockRejectedValueOnce(new Error("sensitive path"));
		const error = await preparePreviewProxy({
			bridge,
			path: "/source.webm",
			signal: new AbortController().signal,
		}).catch((cause) => cause);
		expect(previewProxyFailureDetails(error)).toEqual({ stage: "worker-hdr", error: "Error" });
		expect(bridge.transcodeNativePreviewProxy).toHaveBeenCalledOnce();
		expect(bridge.finishPreviewProxy.mock.calls).toEqual([
			["failed", false],
			["job", false],
		]);
	});

	it("retains the original on unrelated failures and does not log secrets", async () => {
		const bridge = stubPreparation("NotSupportedError");
		const error = await preparePreviewProxy({
			bridge,
			path: "/source.webm",
			signal: new AbortController().signal,
		}).catch((cause) => cause);
		expect(previewProxyFailureDetails(error)).toEqual({
			stage: "transcode",
			error: "NotSupportedError",
		});
		expect(bridge.transcodeNativePreviewProxy).not.toHaveBeenCalled();
		expect(bridge.finishPreviewProxy).toHaveBeenCalledExactlyOnceWith("job", false);
		expect(bridge.openPreviewProxy).toHaveBeenCalledOnce();
	});

	it("cancels the owned native job even if native encoding is still pending", async () => {
		const bridge = stubPreparation("PreviewProxyHdrError");
		const controller = new AbortController();
		bridge.transcodeNativePreviewProxy.mockImplementationOnce(() => {
			queueMicrotask(() => controller.abort());
			return new Promise(() => undefined);
		});
		await expect(
			preparePreviewProxy({ bridge, path: "/source.webm", signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(bridge.finishPreviewProxy).toHaveBeenCalledExactlyOnceWith("job", false);
		expect(bridge.openPreviewProxy).toHaveBeenCalledOnce();
	});

	it("discards the new writer when canceled during the HDR retry open", async () => {
		const retry = vi.fn();
		const bridge = stubPreparation("PreviewProxyHdrError", retry);
		const controller = new AbortController();
		bridge.transcodeNativePreviewProxy.mockRejectedValueOnce(new Error("Decoder unavailable"));
		bridge.openPreviewProxy
			.mockResolvedValueOnce({ id: "native", sourceUrl: "http://source" })
			.mockImplementationOnce(async () => {
				controller.abort();
				return { id: "retry", sourceUrl: "http://renewed" };
			});
		await expect(
			preparePreviewProxy({ bridge, path: "/source.webm", signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(retry).not.toHaveBeenCalled();
		expect(bridge.finishPreviewProxy.mock.calls).toEqual([
			["native", false],
			["retry", false],
		]);
	});
});
