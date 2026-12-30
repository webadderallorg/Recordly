// Writes web-demuxer's inline worker to public/wasm so the renderer can start it from its
// own origin. A blob: worker inherits the page's CSP, which blocks the runtime-compiled
// functions in web-demuxer's WebAssembly bindings; a same-origin worker script does not.
// Run after upgrading web-demuxer: node scripts/sync-web-demuxer-worker.mjs
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const WEB_DEMUXER_PACKAGE = path.join(root, "node_modules/web-demuxer");
export const WEB_DEMUXER_WORKER = path.join(root, "public/wasm/web-demuxer-worker.js");

/** The worker source embedded in web-demuxer's bundle as its longest base64 string. */
export function readPackagedWebDemuxerWorker() {
	const bundle = readFileSync(path.join(WEB_DEMUXER_PACKAGE, "dist/web-demuxer.js"), "utf8");
	const encoded = [...bundle.matchAll(/"([A-Za-z0-9+/=]{5000,})"/g)]
		.map((match) => match[1])
		.sort((left, right) => right.length - left.length)[0];
	if (!encoded) throw new Error("web-demuxer bundle has no embedded worker");
	const license = readFileSync(path.join(WEB_DEMUXER_PACKAGE, "LICENSE"), "utf8").trim();
	return `/*! web-demuxer worker\n${license}\n*/\n${Buffer.from(encoded, "base64").toString("utf8")}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	writeFileSync(WEB_DEMUXER_WORKER, readPackagedWebDemuxerWorker());
	console.log(`Wrote ${path.relative(root, WEB_DEMUXER_WORKER)}`);
}
