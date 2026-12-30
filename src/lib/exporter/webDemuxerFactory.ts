import { WebDemuxer, type WebDemuxerOptions } from "web-demuxer";

const WORKER_NAME = "web-demuxer";
const WORKER_PATH = "/wasm/web-demuxer-worker.js";

/**
 * web-demuxer starts its worker from a blob: URL, and a blob: worker inherits the page's
 * Content Security Policy. The packaged renderer's policy has no 'unsafe-eval', which the
 * worker's WebAssembly bindings need to build their call wrappers, so every demux failed.
 * Start the same worker code from the app's own origin instead: a same-origin worker
 * script takes its policy from its own response, so the page keeps its strict policy.
 * The copy is kept in sync by scripts/sync-web-demuxer-worker.mjs (and a test).
 */
export function createWebDemuxer(options: WebDemuxerOptions): WebDemuxer {
	const workerUrl = getSameOriginWorkerUrl();
	const NativeWorker = globalThis.Worker;
	if (!workerUrl || typeof NativeWorker !== "function") return new WebDemuxer(options);
	// web-demuxer constructs its worker synchronously inside the constructor.
	globalThis.Worker = class extends NativeWorker {
		constructor(url: string | URL, init?: WorkerOptions) {
			super(init?.name === WORKER_NAME ? workerUrl! : url, init);
		}
	} as typeof Worker;
	try {
		return new WebDemuxer(options);
	} finally {
		globalThis.Worker = NativeWorker;
	}
}

function getSameOriginWorkerUrl(): string | null {
	if (typeof window === "undefined" || !window.location) return null;
	// Electron can load local workers beside index.html when the loopback server
	// is unavailable. Resolve within dist/ instead of the filesystem or drive root.
	if (window.location.protocol === "file:") {
		return new URL(`.${WORKER_PATH}`, window.location.href).href;
	}
	if (!/^https?:$/.test(window.location.protocol)) return null;
	return new URL(WORKER_PATH, window.location.href).href;
}
