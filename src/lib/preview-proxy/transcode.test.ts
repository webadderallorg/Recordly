import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyDimensions, proxyVideoBitrate } from "./profile";
import { type ProxyEvent, type ProxyJob, transcodePreviewProxy } from "./transcode";

describe("preview dimensions", () => {
	it.each([
		[3840, 2160, 2560, 1440],
		[2160, 3840, 1440, 2560],
		[1080, 1920, 1080, 1920],
		[1600, 1200, 1600, 1200],
		[320, 180, 320, 180],
		[641, 481, 640, 480],
	])("fits %i × %i without upscaling", (width, height, expectedWidth, expectedHeight) => {
		expect(proxyDimensions(width, height)).toEqual({
			width: expectedWidth,
			height: expectedHeight,
		});
	});

	it.each([
		[3840, 2160, 960, 540],
		[1080, 1920, 540, 960],
		[1600, 1200, 720, 540],
		[320, 180, 320, 180],
	])("fits %i × %i within the fast profile", (width, height, w, h) => {
		expect(proxyDimensions(width, height, "540p")).toEqual({ width: w, height: h });
	});
});

describe("long preview bitrate", () => {
	it("keeps normal quality when the profile fits the cache budget", () => {
		expect(proxyVideoBitrate(60)).toBeUndefined();
		expect(proxyVideoBitrate(29 * 60, "720p")).toBeUndefined();
	});
	it("budgets for high resolution clips even below 30 minutes", () => {
		const duration = 29 * 60;
		expect(proxyVideoBitrate(duration, "1440p")).toBe(
			Math.floor((8 * 750 * 1024 ** 2) / duration),
		);
	});

	it("leaves room for audio and a second two-hour proxy", () => {
		const duration = 2 * 60 * 60;
		const bitrate = proxyVideoBitrate(duration);
		expect(bitrate).toBe(873_813);
		expect((bitrate! * duration) / 8).toBeLessThanOrEqual(750 * 1024 ** 2);
	});

	it("allocates a smaller budget to long 540p previews", () => {
		expect(proxyVideoBitrate(30 * 60, "540p")).toBe(900_000);
		expect(proxyVideoBitrate(2 * 60 * 60, "540p")).toBeLessThan(
			proxyVideoBitrate(2 * 60 * 60)!,
		);
	});

	it("bounds the target to a practical range", () => {
		expect(proxyVideoBitrate(30 * 60)).toBe(1_500_000);
		expect(proxyVideoBitrate(10 * 60 * 60)).toBe(300_000);
	});
});

describe("proxy worker transport", () => {
	afterEach(() => vi.unstubAllGlobals());

	function stubWorker(run: (job: ProxyJob, send: (event: ProxyEvent) => void) => void) {
		const terminate = vi.fn();
		vi.stubGlobal(
			"Worker",
			class {
				terminate = terminate;
				onmessage!: (event: { data: ProxyEvent }) => void;
				postMessage(job: ProxyJob) {
					run(job, (data) => this.onmessage({ data }));
				}
			},
		);
		return terminate;
	}

	it("drains positional writes before announcing completion", async () => {
		const metadata = { width: 1920, height: 1080, duration: 5 };
		const events: string[] = [];
		stubWorker(({ target }, send) => {
			const writer = target.getWriter();
			void writer.write({ type: "write", data: new Uint8Array([0]), position: 1024 });
			void writer.write({ type: "write", data: new Uint8Array([1]), position: 0 });
			void writer.close();
			send({ type: "done", metadata });
		});
		const result = await transcodePreviewProxy({
			source: new Blob(),
			signal: new AbortController().signal,
			target: new WritableStream({
				write: ({ position }) => {
					events.push(String(position));
				},
				close: () => {
					events.push("closed");
				},
			}),
			onProgress: (progress) => events.push(String(progress)),
		});
		expect(result).toEqual(metadata);
		expect(events).toEqual(["1024", "0", "closed", "1"]);
	});

	it("aborts pending metadata reads without publishing a partial proxy", async () => {
		const terminate = stubWorker(() => {});
		const abort = vi.fn();
		const controller = new AbortController();
		const job = transcodePreviewProxy({
			source: new Blob(),
			target: new WritableStream({ abort }),
			signal: controller.signal,
		});
		controller.abort();
		await expect(job).rejects.toMatchObject({ name: "AbortError" });
		expect(terminate).toHaveBeenCalledOnce();
		expect(abort).toHaveBeenCalledOnce();
	});

	it("rejects rather than committing a proxy with missing tracks", async () => {
		stubWorker((_, send) => {
			send({
				type: "error",
				name: "NotSupportedError",
				message: "Unsupported preview tracks",
			});
		});
		const close = vi.fn();
		await expect(
			transcodePreviewProxy({
				source: new Blob(),
				target: new WritableStream({ close }),
				signal: new AbortController().signal,
			}),
		).rejects.toMatchObject({ name: "NotSupportedError" });
		expect(close).not.toHaveBeenCalled();
	});
});
