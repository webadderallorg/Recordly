import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	isPreviewLoadId,
	PREVIEW_LOAD_QUERY,
	type PreviewFileProbe,
	type PreviewHttpRequest,
	type PreviewSourceDiagnostics,
	previewFileSystemCode,
} from "../src/shared/previewDiagnostics";
import { resolveHttpByteRange } from "./httpByteRange";
import { canServeMedia, hasMediaGrant } from "./ipc/preview-proxy/approval";
import { probePreviewFile } from "./mediaPreviewProbe";
import { getMediaContentType } from "./mediaTypes";
import { getPackagedRendererBaseUrl } from "./rendererServer";

export { resolveHttpByteRange } from "./httpByteRange";

const mediaCapabilitySecret = randomBytes(32);
const previewRequests = new Map<string, PreviewHttpRequest[]>();
const MAX_PREVIEW_LOADS = 48;
const MAX_PREVIEW_REQUESTS = 8;

function mediaCapability(filePath: string): string {
	return createHmac("sha256", mediaCapabilitySecret).update(filePath).digest("hex");
}

function validMediaCapability(filePath: string, capability: string): boolean {
	return (
		/^[a-f0-9]{64}$/.test(capability) &&
		timingSafeEqual(Buffer.from(capability), Buffer.from(mediaCapability(filePath)))
	);
}

function beginPreviewRequest(
	key: string,
	method: PreviewHttpRequest["method"],
	rangeRequested: boolean,
	response: ServerResponse,
) {
	const requests = previewRequests.get(key) ?? [];
	const entry: PreviewHttpRequest = { method, rangeRequested, outcome: "pending" };
	previewRequests.delete(key);
	previewRequests.set(key, requests);
	requests.push(entry);
	// Retain the initial response and the most recent ranges.
	if (requests.length > MAX_PREVIEW_REQUESTS) requests.splice(1, 1);
	if (previewRequests.size > MAX_PREVIEW_LOADS) {
		const oldest = previewRequests.keys().next().value;
		if (oldest !== undefined) previewRequests.delete(oldest);
	}
	response.once("close", () => {
		entry.completion = response.writableFinished ? "finished" : "client-closed";
		if (response.headersSent) entry.status = response.statusCode;
	});
	return entry;
}

function isTrustedMediaOrigin(origin: string): boolean {
	// loadFile is the renderer-server startup fallback. Opaque origins still
	// require the per-file capability below; Origin:null alone grants no access.
	if (origin === "null") return true;
	const allowedUrls = [getPackagedRendererBaseUrl(), process.env.VITE_DEV_SERVER_URL];
	return allowedUrls.some((value) => {
		if (!value) return false;
		try {
			return new URL(value).origin === origin;
		} catch {
			return false;
		}
	});
}

let mediaServerBaseUrl: string | null = null;
let mediaServerStartPromise: Promise<string> | null = null;

export function isAllowedMediaPath(realPath: string): boolean {
	return hasMediaGrant(realPath);
}

async function handleMediaRequest(
	request: IncomingMessage,
	response: ServerResponse,
): Promise<void> {
	let diagnostic: PreviewHttpRequest | undefined;
	const note = (
		outcome: PreviewHttpRequest["outcome"],
		details?: Partial<PreviewHttpRequest>,
	) => {
		if (diagnostic) Object.assign(diagnostic, details, { outcome });
	};
	try {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");

		if (url.pathname !== "/video") {
			response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
			response.end("Not Found");
			return;
		}

		const method = request.method;
		if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
			response.writeHead(405, { Allow: "GET, HEAD, OPTIONS" });
			response.end();
			return;
		}

		const rawPath = url.searchParams.get("path");
		const capability = url.searchParams.get("token") ?? "";
		const hasCapability = rawPath !== null && validMediaCapability(rawPath, capability);
		const previewLoad = url.searchParams.get(PREVIEW_LOAD_QUERY);
		const rangeHeader = request.headers.range;
		if (hasCapability && isPreviewLoadId(previewLoad)) {
			diagnostic = beginPreviewRequest(
				`${capability}:${previewLoad}`,
				method,
				Boolean(rangeHeader),
				response,
			);
		}
		const origin = request.headers.origin;
		if (origin && !isTrustedMediaOrigin(origin)) {
			note("origin-denied", { status: 403 });
			response.writeHead(403);
			response.end("Forbidden");
			return;
		}

		if (!rawPath) {
			response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
			response.end("Missing path parameter");
			return;
		}

		// A per-file capability prevents websites and other local clients from
		// guessing an approved recording path and reading it through loopback.
		if (!hasCapability) {
			response.writeHead(403);
			response.end("Forbidden");
			return;
		}

		let pathError: unknown;
		const resolvedPath = await fs.realpath(path.resolve(rawPath)).catch((error: unknown) => {
			pathError = error;
			return null;
		});
		if (!resolvedPath || !(await canServeMedia(resolvedPath))) {
			note(resolvedPath ? "path-not-approved" : "path-resolution-failed", {
				status: 403,
				fileSystemCode: resolvedPath ? undefined : previewFileSystemCode(pathError),
			});
			response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
			response.end("Forbidden");
			return;
		}

		const stat = await fs.stat(resolvedPath);
		if (!stat.isFile()) {
			note("not-a-file", { status: 404 });
			response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
			response.end("Not Found");
			return;
		}

		const contentType = getMediaContentType(resolvedPath);
		const fileSize = stat.size;
		if (diagnostic) Object.assign(diagnostic, { contentType, fileBytes: fileSize });

		const corsHeaders = {
			...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
			Vary: "Origin",
			"X-Content-Type-Options": "nosniff",
			"Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
		};

		if (method === "OPTIONS") {
			note("preflight", { status: 204 });
			response.writeHead(204, {
				...corsHeaders,
				"Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
				"Access-Control-Allow-Headers": "Range",
			});
			response.end();
			return;
		}

		const range = rangeHeader ? resolveHttpByteRange(rangeHeader, fileSize) : null;
		if (rangeHeader && !range) {
			note(fileSize === 0 ? "empty-file" : "range-unsatisfiable", { status: 416 });
			response.writeHead(416, { ...corsHeaders, "Content-Range": `bytes */${fileSize}` });
			response.end();
			return;
		}

		const status = range ? 206 : 200;
		note(range ? "partial" : "full", {
			status,
			contentStart: range?.start,
			contentEnd: range?.end,
		});
		response.writeHead(status, {
			...corsHeaders,
			...(range && { "Content-Range": `bytes ${range.start}-${range.end}/${fileSize}` }),
			"Accept-Ranges": "bytes",
			"Content-Length": String(range ? range.end - range.start + 1 : fileSize),
			"Content-Type": contentType,
			"Cache-Control": "no-cache",
		});
		if (method === "HEAD") {
			response.end();
			return;
		}
		if (response.destroyed) return;
		const stream = createReadStream(resolvedPath, range ?? undefined);
		response.once("close", () => stream.destroy());
		stream.once("error", (error) => {
			note("read-failed", { fileSystemCode: previewFileSystemCode(error) });
			response.destroy();
		});
		stream.pipe(response);
	} catch (error) {
		const fileSystemCode = previewFileSystemCode(error);
		const status = fileSystemCode === "ENOENT" ? 404 : 500;
		note("request-failed", { status, fileSystemCode });
		if (response.headersSent) {
			response.destroy();
			return;
		}
		if (status === 404) {
			response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
			response.end("Not Found");
			return;
		}

		console.error(`[media-server] Error handling request: ${fileSystemCode}`);
		response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
		response.end("Internal Server Error");
	}
}

async function inspectPreviewFile(
	filePath: string,
	signal: AbortSignal,
): Promise<PreviewFileProbe> {
	try {
		const realPath = await fs.realpath(filePath);
		// Same rule as serving: approval follows the canonical file, so an alias spelling still counts.
		if (!isAllowedMediaPath(realPath))
			return { status: "skipped", reason: "path-not-approved" };
		const stat = await fs.stat(realPath);
		if (!stat.isFile()) return { status: "skipped", reason: "not-a-file" };
		const probe = stat.size
			? await probePreviewFile(realPath, signal)
			: { status: "skipped" as const, reason: "empty-file" };
		return { ...probe, fileBytes: stat.size, contentType: getMediaContentType(realPath) };
	} catch (error) {
		return { status: "unavailable", reason: previewFileSystemCode(error) };
	}
}

export async function inspectMediaPreview(
	baseUrl: string | null,
	previewUrl: unknown,
): Promise<PreviewSourceDiagnostics | null> {
	if (typeof previewUrl !== "string" || previewUrl.length > 65_536) return null;
	const url = URL.parse(previewUrl);
	if (!url) return null;
	let filePath: string;
	let requestKey: string | undefined;
	if (url.protocol === "file:") {
		try {
			filePath = fileURLToPath(url);
		} catch {
			return null;
		}
		if (!isAllowedMediaPath(filePath))
			return { requests: [], file: { status: "skipped", reason: "path-not-approved" } };
	} else {
		if (url.origin !== baseUrl || url.pathname !== "/video") return null;
		const candidate = url.searchParams.get("path");
		const capability = url.searchParams.get("token") ?? "";
		const loadId = url.searchParams.get(PREVIEW_LOAD_QUERY);
		if (!candidate || !isPreviewLoadId(loadId) || !validMediaCapability(candidate, capability))
			return null;
		filePath = candidate;
		requestKey = `${capability}:${loadId}`;
	}

	// Return the HTTP trace even if a drive or the media inspector stalls.
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const file = await Promise.race([
			inspectPreviewFile(filePath, controller.signal),
			new Promise<PreviewFileProbe>((resolve) => {
				timer = setTimeout(() => {
					controller.abort();
					resolve({ status: "timed-out" });
				}, 1200);
			}),
		]);
		const requests = requestKey ? (previewRequests.get(requestKey) ?? []) : [];
		return { requests: requests.map((entry) => ({ ...entry })), file };
	} finally {
		clearTimeout(timer);
	}
}

export function getMediaServerBaseUrl(): string | null {
	return mediaServerBaseUrl;
}

export function createMediaServer() {
	return createServer((request, response) => {
		void handleMediaRequest(request, response);
	});
}

export async function ensureMediaServer(): Promise<string> {
	if (mediaServerBaseUrl) {
		return mediaServerBaseUrl;
	}

	if (mediaServerStartPromise) {
		return mediaServerStartPromise;
	}

	mediaServerStartPromise = new Promise((resolve, reject) => {
		const server = createMediaServer();

		server.once("error", (error) => {
			reject(error);
		});

		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				reject(new Error("Media server did not expose a TCP address"));
				return;
			}

			mediaServerBaseUrl = `http://127.0.0.1:${address.port}`;
			console.log(`[media-server] Listening at ${mediaServerBaseUrl}`);
			resolve(mediaServerBaseUrl);
		});
	});

	try {
		return await mediaServerStartPromise;
	} finally {
		mediaServerStartPromise = null;
	}
}

export function buildMediaUrl(baseUrl: string, filePath: string): string {
	const resolved = path.resolve(filePath);
	return `${baseUrl}/video?path=${encodeURIComponent(resolved)}&token=${mediaCapability(resolved)}`;
}
