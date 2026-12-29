import { spawn } from "node:child_process";
import path from "node:path";
import { app, ipcMain, type WebContents } from "electron";
import { getMediaContentType } from "../../mediaTypes";
import { isTrustedRenderer } from "../../trustedRenderer";
import { ensureSwiftHelperBinary, resolveUnpackedAppPath } from "../paths/binaries";
import { resolveApprovedLocalMediaPath } from "../project/manager";
import { approvedLocalReadPaths, currentProjectContextVersion } from "../state";

type Region = { x: number; y: number; width: number; height: number };

function isRegion(value: unknown): value is Region {
	if (!value || typeof value !== "object") return false;
	const { x, y, width, height } = value as Region;
	return (
		[x, y, width, height].every(Number.isFinite) &&
		x >= 0 &&
		y >= 0 &&
		width > 0 &&
		height > 0 &&
		x + width <= 1.000001 &&
		y + height <= 1.000001
	);
}

type Kind = "text" | "faces";
type Mode = Kind | "sensitive";
export type ScanRequest = {
	path: string;
	startMs: number;
	endMs: number;
	more?: boolean;
	crop: Region;
	modes: Mode[];
};
export type ScanFrame = {
	timeMs: number;
	boxes: Array<Region & { kind: Kind; key?: string }>;
};

function region({ x, y, width, height }: Region): Region {
	return { x, y, width, height };
}

function scanRequest(value: unknown): ScanRequest {
	const { path: source, startMs, endMs, more, crop, modes } = (value ?? {}) as ScanRequest;
	if (
		typeof source !== "string" ||
		!path.isAbsolute(source) ||
		source.includes("\0") ||
		!Number.isFinite(startMs) ||
		!Number.isFinite(endMs) ||
		startMs < 0 ||
		endMs <= startMs ||
		endMs - startMs > 5000.001 ||
		!isRegion(crop) ||
		!Array.isArray(modes) ||
		!modes.length ||
		modes.length > 3 ||
		!Array.from(modes).every((mode) => ["faces", "sensitive", "text"].includes(mode))
	)
		throw new Error("Invalid Vision scan request.");
	return {
		path: source,
		startMs,
		endMs,
		...(more === true ? { more: true } : {}),
		crop: region(crop),
		modes: [...new Set(modes)],
	};
}

function readScan(value: unknown, request: ScanRequest): ScanFrame[] {
	const invalid = new Error("Incomplete Vision scan response.");
	// Even frames with no matches must appear, so gaps cannot look like clean frames.
	const count = Math.min(50, Math.ceil((request.endMs - request.startMs) / 100));
	if (!Array.isArray(value) || value.length !== count) throw invalid;
	const kinds = new Set(request.modes.map((mode) => (mode === "sensitive" ? "text" : mode)));
	return value.map((frame, index) => {
		const timeMs = request.startMs + index * 100;
		if (
			!Number.isFinite(frame?.timeMs) ||
			Math.abs(frame.timeMs - timeMs) > 0.001 ||
			!Array.isArray(frame.boxes) ||
			frame.boxes.length > 512
		)
			throw invalid;
		const boxes = frame.boxes.map((box: ScanFrame["boxes"][number]) => {
			if (!isRegion(box) || !kinds.has(box.kind)) throw invalid;
			const { kind, key } = box;
			if (
				key !== undefined &&
				(kind !== "text" || typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key))
			)
				throw invalid;
			return { ...region(box), kind, ...(key === undefined ? {} : { key }) };
		});
		return { timeMs, boxes };
	});
}

function visionBinary() {
	const name = "recordly-vision-masks";
	return ensureSwiftHelperBinary(
		resolveUnpackedAppPath("electron", "native", "VisionMasks.swift"),
		path.join(app.getPath("userData"), "native-tools", name),
		"Apple Vision helper",
		name,
	);
}

// One helper per scan. Send the next batch only after validating the previous
// response so long recordings cannot fill an unbounded stdout buffer.
function openScanner(binary: string) {
	const child = spawn(binary, ["scan"], { stdio: ["pipe", "pipe", "ignore"] });
	const output = child.stdout[Symbol.asyncIterator]();
	const stop = () => child.kill();
	child.stdin.on("error", stop);
	child.on("error", () => child.stdout.destroy());
	async function analyze(input: ScanRequest) {
		// Initial model compilation can take several minutes on a busy Mac.
		const timer = setTimeout(stop, input.startMs === 0 ? 300_000 : 180_000);
		try {
			child.stdin.write(JSON.stringify(input) + "\n");
			const parts: Buffer[] = [];
			let size = 0;
			while (true) {
				const { done, value } = await output.next();
				if (done) throw new Error("Vision scan failed.");
				const chunk = value as Buffer;
				size += chunk.length;
				if (size > 8 * 1024 * 1024) throw new Error("Vision scan response too large.");
				parts.push(chunk);
				if (chunk.includes(10)) break;
			}
			try {
				return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
			} catch {
				// Do not expose helper output through JSON parser errors.
				throw new Error("Invalid Vision response.");
			}
		} finally {
			clearTimeout(timer);
		}
	}
	return { analyze, stop };
}

function startSession(owner: WebContents, onClose: () => void) {
	const project = currentProjectContextVersion;
	let closed = false;
	let scanner: ReturnType<typeof openScanner> | undefined;
	let idle: ReturnType<typeof setTimeout> | undefined;
	let busy = false;
	let expected: number | undefined;

	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(idle);
		onClose();
		scanner?.stop();
		owner.removeListener("destroyed", close);
		owner.removeListener("render-process-gone", close);
		owner.removeListener("did-start-navigation", navigate);
	}
	function navigate(details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) {
		if (details.isMainFrame && !details.isSameDocument) close();
	}
	owner.on("destroyed", close);
	owner.on("render-process-gone", close);
	owner.on("did-start-navigation", navigate);

	async function scan(request: ScanRequest) {
		if (busy) throw new Error("Vision is already scanning.");
		busy = true;
		clearTimeout(idle);
		try {
			if (expected !== undefined && request.startMs !== expected)
				throw new Error("Unexpected Vision scan range.");
			const source = await resolveApprovedLocalMediaPath(request.path);
			if (!source || !getMediaContentType(source).startsWith("video/"))
				throw new Error("Unapproved Vision source.");
			const checkSource = () => {
				if (closed) throw new Error("Vision tracking canceled.");
				if (project !== currentProjectContextVersion || !approvedLocalReadPaths.has(source))
					throw new Error("Unapproved Vision source.");
			};
			checkSource();
			if (!scanner) {
				const binary = await visionBinary();
				checkSource();
				scanner = openScanner(binary);
			}
			const result = await scanner.analyze({ ...request, path: source });
			checkSource();
			const frames = readScan(result, request);
			if (request.more) {
				expected = request.endMs;
				idle = setTimeout(close, 30_000);
			} else close();
			return frames;
		} catch (error) {
			const canceled = closed;
			close();
			if (canceled) throw new Error("Vision tracking canceled.");
			throw error;
		} finally {
			busy = false;
		}
	}
	return { owner, scan, close };
}

export function registerVisionMaskHandlers() {
	let tracking: ReturnType<typeof startSession> | undefined;
	ipcMain.handle("cancel-mask-tracking", (event) => {
		if (!isTrustedRenderer(event)) throw new Error("Untrusted Vision caller.");
		if (tracking?.owner === event.sender) tracking.close();
	});
	ipcMain.handle("scan-mask-regions", async (event, value: unknown) => {
		if (!isTrustedRenderer(event)) throw new Error("Untrusted Vision caller.");
		if (process.platform !== "darwin") throw new Error("Vision requires macOS.");
		const request = scanRequest(value);
		if (!tracking) {
			tracking = startSession(event.sender, () => {
				tracking = undefined;
			});
		}
		if (tracking.owner !== event.sender) throw new Error("Vision is already scanning.");
		return tracking.scan(request);
	});
}
