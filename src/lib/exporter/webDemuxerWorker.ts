/**
 * Same-origin copy of the web-demuxer worker script. The file is generated from
 * the installed package by `scripts/sync-web-demuxer-worker.mjs`.
 *
 * web-demuxer normally starts its worker from an inline blob URL. Blob workers
 * inherit the renderer Content-Security-Policy, which omits 'unsafe-eval', and
 * the Emscripten runtime builds ccall invokers with `new Function`, so metadata
 * reads fail in the packaged app. Serving the worker from this path lets
 * electron/rendererServer.ts grant 'unsafe-eval' to that response only.
 */
export const WEB_DEMUXER_WORKER_PATH = "/web-demuxer-worker.js";

export function getWebDemuxerWorkerUrl(): string {
	// Packaged and dev renderers are served over HTTP from the app root. Keep a
	// document-relative fallback for any file:// renderer.
	const workerPath =
		window.location.protocol === "file:"
			? `./${WEB_DEMUXER_WORKER_PATH.slice(1)}`
			: WEB_DEMUXER_WORKER_PATH;
	return new URL(workerPath, window.location.href).href;
}
