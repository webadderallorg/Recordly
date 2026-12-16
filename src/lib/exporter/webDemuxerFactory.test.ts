import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const constructed = vi.hoisted(() => [] as Array<string | URL>);
vi.mock("web-demuxer", () => ({
	WebDemuxer: class {
		constructor() {
			// Mirrors web-demuxer 4: the worker is created inside the constructor.
			constructed.push(
				(
					new Worker("blob:inline-worker", { name: "web-demuxer" }) as unknown as {
						url: string;
					}
				).url,
			);
		}
	},
}));

import { createWebDemuxer } from "./webDemuxerFactory";

class RecordingWorker {
	constructor(readonly url: string | URL) {}
}

afterEach(() => {
	vi.unstubAllGlobals();
	constructed.length = 0;
});

describe("web-demuxer worker origin", () => {
	it("starts the demuxer worker from the app's origin and restores Worker", () => {
		vi.stubGlobal("Worker", RecordingWorker);
		vi.stubGlobal("window", { location: new URL("http://127.0.0.1:4100/tests/export.html") });
		createWebDemuxer({ wasmFilePath: "http://127.0.0.1:4100/wasm/web-demuxer.wasm" });
		expect(constructed).toEqual(["http://127.0.0.1:4100/wasm/web-demuxer-worker.js"]);
		expect(globalThis.Worker).toBe(RecordingWorker);
	});

	it.each([
		"file:///C:/Program%20Files/Recordly/resources/app.asar/dist/",
		"file:///Applications/Recordly.app/Contents/Resources/app.asar/dist/",
	])("loads the worker alongside the packaged file fallback at %s", (base) => {
		vi.stubGlobal("Worker", RecordingWorker);
		vi.stubGlobal("window", { location: new URL("index.html?windowType=editor", base) });
		createWebDemuxer({});
		expect(constructed).toEqual([`${base}wasm/web-demuxer-worker.js`]);
		expect(globalThis.Worker).toBe(RecordingWorker);
	});

	it("keeps the library's own worker outside app protocols", () => {
		vi.stubGlobal("Worker", RecordingWorker);
		vi.stubGlobal("window", { location: new URL("about:blank") });
		createWebDemuxer({});
		expect(constructed).toEqual(["blob:inline-worker"]);
	});

	it("ships the same worker code as the installed web-demuxer", async () => {
		const { readPackagedWebDemuxerWorker, WEB_DEMUXER_WORKER } = await import(
			"../../../scripts/sync-web-demuxer-worker.mjs"
		);
		// After upgrading web-demuxer, run: node scripts/sync-web-demuxer-worker.mjs
		expect(readFileSync(WEB_DEMUXER_WORKER, "utf8")).toBe(readPackagedWebDemuxerWorker());
	});
});
