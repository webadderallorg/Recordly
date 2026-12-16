import { afterEach, describe, expect, it, vi } from "vitest";
import {
	preparePreviewProxy,
	previewMatchesSource,
	previewProxyFailureDetails,
} from "./proxyMedia";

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

	function stubPreparation(workerError: string) {
		vi.stubGlobal(
			"Worker",
			class {
				onmessage!: (event: { data: unknown }) => void;
				postMessage() {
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
			finishPreviewProxy: vi.fn().mockResolvedValue({ url: "http://proxy" }),
			writePreviewProxy: vi.fn(),
			transcodeNativePreviewProxy: vi.fn().mockResolvedValue({ backend: "ffmpeg-cpu" }),
		};
	}

	it("tone maps only an explicit HDR rejection and commits once", async () => {
		const bridge = stubPreparation("PreviewProxyHdrError");
		await expect(
			preparePreviewProxy({
				bridge,
				path: "/source.webm",
				signal: new AbortController().signal,
			}),
		).resolves.toBe("http://proxy");
		expect(bridge.transcodeNativePreviewProxy).toHaveBeenCalledExactlyOnceWith("job");
		expect(bridge.finishPreviewProxy).toHaveBeenCalledExactlyOnceWith("job", true);
		expect(bridge.writePreviewProxy).not.toHaveBeenCalled();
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
	});
});
