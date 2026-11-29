// web-demuxer 4.0.0 starts its Emscripten worker from an inline blob URL. Blob
// workers inherit the renderer Content-Security-Policy, and the Emscripten
// runtime compiles ccall invokers with `new Function`, so the packaged renderer
// (script-src without 'unsafe-eval') cannot read any media metadata.
//
// This script keeps two artifacts in sync with the installed package:
//   1. public/web-demuxer-worker.js - the same worker source, served same-origin
//      so electron/rendererServer.ts can attach a worker-only CSP that allows
//      'unsafe-eval'.
//   2. a one-line patch adding the `workerUrl` option to WebDemuxer, so the
//      exporter can point the library at that file.
//
// Run `node scripts/sync-web-demuxer-worker.mjs` after changing the web-demuxer
// version; `--check` verifies the generated worker and patch without writing.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = path.join(repoRoot, "node_modules", "web-demuxer");
const vendorPath = path.join(packageDir, "dist", "web-demuxer.js");
const typesPath = path.join(packageDir, "dist", "web-demuxer.d.ts");
const workerPath = path.join(repoRoot, "public", "web-demuxer-worker.js");

const EMBEDDED_WORKER = /[A-Za-z0-9+/=]{1000,}/g;
const WORKER_SIGNATURE = '(function(){"use strict";';

const UNPATCHED_CONSTRUCTOR = "this.wasmWorker = new a({";
const PATCHED_CONSTRUCTOR =
	'this.wasmWorker = l?.workerUrl ? new Worker(l.workerUrl, { name: "web-demuxer" }) : new a({';

const TYPES_ANCHOR = "    wasmFilePath?: string;";
const TYPES_ADDITION = [
	"    /**",
	"     * Load the worker script from this same-origin URL instead of an inline",
	"     * blob. Required when the page CSP omits 'unsafe-eval'.",
	"     */",
	"    workerUrl?: string;",
].join("\n");

function extractEmbeddedWorker(vendorSource) {
	const candidates = Array.from(vendorSource.matchAll(EMBEDDED_WORKER), ([match]) => match).filter(
		(match) => {
			const decoded = Buffer.from(match, "base64").toString("utf8");
			return decoded.startsWith(WORKER_SIGNATURE);
		},
	);
	if (candidates.length !== 1) {
		throw new Error(
			`Expected exactly one embedded web-demuxer worker, found ${candidates.length}. ` +
				"Re-check scripts/sync-web-demuxer-worker.mjs against the installed web-demuxer version.",
		);
	}
	return Buffer.from(candidates[0], "base64").toString("utf8");
}

function patchVendor(vendorSource) {
	const occurrences = vendorSource.split(UNPATCHED_CONSTRUCTOR).length - 1;
	if (occurrences === 1) return vendorSource.replace(UNPATCHED_CONSTRUCTOR, PATCHED_CONSTRUCTOR);
	if (vendorSource.includes(PATCHED_CONSTRUCTOR)) return vendorSource;
	throw new Error(
		"Could not find the web-demuxer worker constructor. " +
			"The installed web-demuxer bundle changed; update scripts/sync-web-demuxer-worker.mjs.",
	);
}

function patchTypes(typesSource) {
	if (typesSource.includes("workerUrl?: string;")) return typesSource;
	if (!typesSource.includes(TYPES_ANCHOR)) {
		throw new Error(
			"Could not find WebDemuxerOptions in web-demuxer.d.ts. " +
				"The installed web-demuxer types changed; update scripts/sync-web-demuxer-worker.mjs.",
		);
	}
	const newline = typesSource.includes("\r\n") ? "\r\n" : "\n";
	return typesSource.replace(
		TYPES_ANCHOR,
		`${TYPES_ANCHOR}${newline}${TYPES_ADDITION.replaceAll("\n", newline)}`,
	);
}

export async function readWebDemuxerState() {
	const vendorSource = await readFile(vendorPath, "utf8");
	return {
		workerSource: extractEmbeddedWorker(vendorSource),
		vendorPatched: vendorSource.includes(PATCHED_CONSTRUCTOR),
	};
}

export async function syncWebDemuxerWorker() {
	const vendorSource = await readFile(vendorPath, "utf8");
	const typesSource = await readFile(typesPath, "utf8");
	const workerSource = extractEmbeddedWorker(vendorSource);

	const nextVendor = patchVendor(vendorSource);
	const nextTypes = patchTypes(typesSource);
	if (nextVendor !== vendorSource) await writeFile(vendorPath, nextVendor);
	if (nextTypes !== typesSource) await writeFile(typesPath, nextTypes);

	const existingWorker = await readFile(workerPath, "utf8").catch(() => "");
	if (existingWorker !== workerSource) await writeFile(workerPath, workerSource);

	return {
		vendorPatched: nextVendor !== vendorSource,
		typesPatched: nextTypes !== typesSource,
		workerUpdated: existingWorker !== workerSource,
	};
}

export async function checkWebDemuxerWorker() {
	const problems = [];
	const state = await readWebDemuxerState();
	if (!state.vendorPatched) {
		problems.push("web-demuxer bundle is missing the workerUrl patch");
	}
	const typesSource = await readFile(typesPath, "utf8");
	if (!typesSource.includes("workerUrl?: string;")) {
		problems.push("web-demuxer types are missing workerUrl");
	}
	const workerSource = await readFile(workerPath, "utf8").catch(() => null);
	if (workerSource === null) {
		problems.push("public/web-demuxer-worker.js is missing");
	} else if (workerSource !== state.workerSource) {
		problems.push("public/web-demuxer-worker.js does not match the installed web-demuxer worker");
	}
	return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv.includes("--check")) {
		const problems = await checkWebDemuxerWorker();
		if (problems.length > 0) {
			console.error(
				`web-demuxer worker is out of sync:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\n` +
					"Run: node scripts/sync-web-demuxer-worker.mjs",
			);
			process.exit(1);
		}
		console.log("web-demuxer worker and workerUrl patch are up to date.");
	} else {
		const result = await syncWebDemuxerWorker();
		console.log(
			[
				result.vendorPatched ? "patched dist/web-demuxer.js" : "dist/web-demuxer.js already patched",
				result.typesPatched ? "patched dist/web-demuxer.d.ts" : "types already patched",
				result.workerUpdated
					? "wrote public/web-demuxer-worker.js"
					: "public/web-demuxer-worker.js already current",
			].join("; "),
		);
	}
}
