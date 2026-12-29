import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ViteDevServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import {
	assertWebcamSegmentationAssets,
	getWebcamSegmentationPackageDirectory,
	WEBCAM_SEGMENTATION_ASSET_FILES,
	webcamSegmentationAssetsPlugin,
} from "../../webcamSegmentationAssets";

describe("webcam segmentation package assets", () => {
	it("contains every runtime file emitted by the build", () => {
		const packageDirectory = getWebcamSegmentationPackageDirectory();
		expect(() => assertWebcamSegmentationAssets(packageDirectory)).not.toThrow();
		for (const fileName of WEBCAM_SEGMENTATION_ASSET_FILES) {
			expect(fs.statSync(path.join(packageDirectory, fileName)).isFile()).toBe(true);
		}
	});
});

it.each([
	false,
	true,
])("handles an asset read failure after Vite starts (headers sent: %s)", (headersSent) => {
	const plugin = webcamSegmentationAssetsPlugin();
	const use = vi.fn();
	if (typeof plugin.configureServer !== "function") throw new Error("Missing middleware");
	plugin.configureServer({ middlewares: { use } } as unknown as ViteDevServer);
	const middleware = use.mock.calls[0][0];
	const asset = new PassThrough();
	const response = Object.assign(new PassThrough(), { headersSent, setHeader: vi.fn() });
	const destroy = vi.spyOn(response, "destroy").mockReturnValue(response);
	const next = vi.fn();
	const read = vi
		.spyOn(fs, "createReadStream")
		.mockReturnValueOnce(asset as unknown as fs.ReadStream);
	try {
		middleware({ url: "/webcam-segmentation/selfie_segmentation.tflite" }, response, next);
		const error = new Error("Model disappeared");
		asset.emit("error", error);
		if (headersSent) {
			expect(destroy).toHaveBeenCalledExactlyOnceWith(error);
			expect(next).not.toHaveBeenCalled();
		} else {
			expect(next).toHaveBeenCalledExactlyOnceWith(error);
			expect(destroy).not.toHaveBeenCalled();
		}
	} finally {
		read.mockRestore();
		destroy.mockRestore();
		asset.destroy();
		response.destroy();
	}
});
