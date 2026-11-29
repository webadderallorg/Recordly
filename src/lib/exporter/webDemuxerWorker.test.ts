import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getWebDemuxerWorkerUrl, WEB_DEMUXER_WORKER_PATH } from "./webDemuxerWorker";

const syncScript = fileURLToPath(
	new URL("../../../scripts/sync-web-demuxer-worker.mjs", import.meta.url),
);

describe("web-demuxer worker assets", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("resolves the worker from the renderer origin", () => {
		vi.stubGlobal("window", {
			location: { protocol: "http:", href: "http://127.0.0.1:49152/?windowType=editor" },
		});
		expect(WEB_DEMUXER_WORKER_PATH).toBe("/web-demuxer-worker.js");
		expect(getWebDemuxerWorkerUrl()).toBe("http://127.0.0.1:49152/web-demuxer-worker.js");
	});

	it("keeps the worker next to the document for file renderers", () => {
		vi.stubGlobal("window", {
			location: { protocol: "file:", href: "file:///C:/Recordly/dist/index.html" },
		});
		expect(getWebDemuxerWorkerUrl()).toBe("file:///C:/Recordly/dist/web-demuxer-worker.js");
	});

	it("keeps the generated worker and the workerUrl patch in sync with the package", () => {
		expect(() =>
			execFileSync(process.execPath, [syncScript, "--check"], { stdio: "pipe" }),
		).not.toThrow();
	});
});
