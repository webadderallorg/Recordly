import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import { parseAvailableFfmpegEncoders } from "../nativeVideoArgs/encoding";
import { recordAppProcessDiagnostic } from "../register/exportDiagnostics";
import {
	type MediaTool,
	type MediaToolSource,
	mediaToolProcessFailure,
	recordMediaToolFailure,
} from "./launchDiagnostics";

const nodeRequire = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
type BinaryProbe = {
	result: Promise<string | null>;
	retry: boolean;
	expiresAt?: number;
};
const binaryProbes = new Map<string, BinaryProbe>();
const TRANSIENT_FAILURE_TTL_MS = 30_000;
const RETRY_TIMEOUT_MS = 15_000;
const systemFfmpegCapabilities = new Map<string, Promise<boolean>>();
const filterProbes = new Map<string, Promise<ReadonlySet<string>>>();
const FFMPEG_PATH_OVERRIDE_ENV = "RECORDLY_FFMPEG_PATH";
const BINARY_PROBE_OPTIONS = {
	timeout: 5000,
	killSignal: "SIGKILL",
	windowsHide: true,
} as const;

function isExecutableFile(filePath: string): boolean {
	try {
		if (!statSync(filePath).isFile()) return false;
		accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function loadFfmpegStatic(): string | null {
	try {
		const moduleExports = nodeRequire("ffmpeg-static");
		if (typeof moduleExports === "string") {
			return moduleExports;
		}

		if (typeof moduleExports?.default === "string") {
			return moduleExports.default as string;
		}
	} catch {
		// ffmpeg-static not available; fall through to system FFmpeg
	}

	return null;
}

export function loadFfprobeStatic(): string | null {
	try {
		const moduleExports = nodeRequire("ffprobe-static");
		if (typeof moduleExports === "string") {
			return moduleExports;
		}

		if (typeof moduleExports?.path === "string") {
			return moduleExports.path as string;
		}

		if (typeof moduleExports?.default === "string") {
			return moduleExports.default as string;
		}

		if (typeof moduleExports?.default?.path === "string") {
			return moduleExports.default.path as string;
		}
	} catch {
		// ffprobe-static not available; fall through to system FFprobe
	}

	return null;
}

async function readCommandOutput(
	command: string,
	args: string[],
	onFailure?: (error: unknown) => void,
): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync(command, args, BINARY_PROBE_OPTIONS);
		return stdout;
	} catch (error) {
		onFailure?.(error);
		return null;
	}
}

function binaryPathKey(binaryPath: string) {
	return process.platform === "win32"
		? path.win32.normalize(binaryPath).toLowerCase()
		: path.normalize(binaryPath);
}

async function findSystemBinaries(tool: MediaTool, excludedPath?: string): Promise<string[]> {
	const locator = process.platform === "win32" ? "where" : "which";
	const output = await readCommandOutput(locator, [tool], (error) => {
		const failure = mediaToolProcessFailure(error);
		if (failure.syscall === "spawn")
			recordMediaToolFailure(tool, "system-lookup", "system", failure);
	});
	const candidates = (output ?? "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (process.platform === "win32") {
		// A separate process launch for where.exe may fail for the same reason.
		if (candidates.length === 0) {
			for (const entry of (process.env.PATH ?? "").split(path.win32.delimiter)) {
				const directory = entry.trim().replace(/^"(.*)"$/, "$1");
				if (path.win32.isAbsolute(directory)) {
					candidates.push(path.win32.join(directory, `${tool}.exe`));
				}
			}
		}
	} else {
		// Electron's shell may lack the user's PATH.
		candidates.push(
			...["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map((dir) =>
				path.join(dir, tool),
			),
		);
	}
	const seen = new Set(excludedPath ? [binaryPathKey(excludedPath)] : []);
	return candidates.filter((candidate) => {
		const key = binaryPathKey(candidate);
		if (seen.has(key)) return false;
		seen.add(key);
		return isExecutableFile(candidate);
	});
}

function isTransientProbeFailure(problem: string) {
	return problem === "ETIMEDOUT" || problem === "UNKNOWN";
}

function probeBinary(
	tool: MediaTool,
	binaryPath: string,
	source: MediaToolSource,
	retry = false,
): Promise<string | null> {
	const key = binaryPathKey(binaryPath);
	const cached = binaryProbes.get(key);
	if (cached && (!cached.expiresAt || cached.expiresAt > Date.now())) {
		// Only replace a completed transient failure. Concurrent requests and
		// immediate capture recovery share the same slow launch attempt.
		if (!retry || cached.retry || !cached.expiresAt) return cached.result;
	}

	// Node's promisified execFile can still throw synchronously at spawn().
	const options = retry
		? { ...BINARY_PROBE_OPTIONS, timeout: RETRY_TIMEOUT_MS }
		: BINARY_PROBE_OPTIONS;
	const result = Promise.resolve()
		.then(() => execFileAsync(binaryPath, ["-version"], options))
		.then(
			() => null,
			(error: unknown) => {
				const failure = mediaToolProcessFailure(error);
				recordMediaToolFailure(tool, "version-probe", source, failure, binaryPath);
				const problem = failure.killed
					? "ETIMEDOUT"
					: failure.signal
						? `terminated by ${failure.signal}`
						: typeof failure.code === "number"
							? `exit status ${failure.code}`
							: (failure.code ?? "process launch failed");
				const label = source === "override" ? FFMPEG_PATH_OVERRIDE_ENV : source;
				if (isTransientProbeFailure(problem))
					probe.expiresAt = Date.now() + TRANSIENT_FAILURE_TTL_MS;
				console.warn(`[${tool}] Skipping unusable ${label} binary (${problem}).`);
				return problem;
			},
		);
	const probe: BinaryProbe = { result, retry };
	binaryProbes.set(key, probe);
	return result;
}

async function probeSystemBinaries(tool: MediaTool, candidates: string[]) {
	for (const candidate of candidates) {
		if ((await probeBinary(tool, candidate, "system")) === null) return candidate;
	}
	return null;
}

async function resolveBinaryPath(
	tool: MediaTool,
	bundledPaths: (string | null)[],
	resolveSystem: () => Promise<string | null>,
	excludedPath?: string,
): Promise<string> {
	let bundledFailure: string | undefined;
	let retryPath: string | undefined;
	for (const candidate of bundledPaths) {
		if (!candidate) continue;
		const bundledPath = app.isPackaged
			? candidate.replace(/\.asar([/\\])/, ".asar.unpacked$1")
			: candidate;
		if (excludedPath && binaryPathKey(bundledPath) === binaryPathKey(excludedPath)) continue;
		if (!existsSync(bundledPath)) continue;
		const problem = await probeBinary(tool, bundledPath, "bundled");
		if (problem === null) return bundledPath;
		if (isTransientProbeFailure(problem)) retryPath ??= bundledPath;
		bundledFailure ??= problem;
	}

	const systemBinary = await resolveSystem();
	if (bundledFailure !== undefined || excludedPath) {
		void recordAppProcessDiagnostic(
			systemBinary ? "info" : "warn",
			`[media-tool] ${JSON.stringify({
				tool,
				stage: "system-fallback",
				outcome: systemBinary ? "selected" : "unavailable",
			})}`,
		);
	}
	if (systemBinary) return systemBinary;
	// Prefer a working fallback immediately. Otherwise allow a cold executable
	// more time to start before declaring a recording impossible to validate.
	if (retryPath && (await probeBinary(tool, retryPath, "bundled", true)) === null)
		return retryPath;
	const label = tool === "ffmpeg" ? "FFmpeg" : "FFprobe";
	if (bundledFailure !== undefined) {
		throw new Error(
			`Bundled ${label} could not run (${bundledFailure}), and no system ${label} could be used. Make ${tool} available on PATH.`,
		);
	}

	throw new Error(
		`${label} binary is unavailable. Install ${tool}-static for this platform or make ${tool} available on PATH.`,
	);
}

async function resolveFfmpegPathOverride(excludedPath?: string): Promise<string | null> {
	const override = process.env[FFMPEG_PATH_OVERRIDE_ENV]?.trim();
	if (!override) return null;
	const absolute = path.resolve(override);
	if (excludedPath && binaryPathKey(absolute) === binaryPathKey(excludedPath)) return null;
	if (!isExecutableFile(absolute)) {
		console.warn(`[FFmpeg] ${FFMPEG_PATH_OVERRIDE_ENV} is not an executable file: ${absolute}`);
		return null;
	}
	return (await probeBinary("ffmpeg", absolute, "override")) === null ? absolute : null;
}

function supportsRecordlyExports(binaryPath: string): Promise<boolean> {
	const cached = systemFfmpegCapabilities.get(binaryPath);
	if (cached !== undefined) return cached;

	const check = checkRecordlyExportSupport(binaryPath);
	systemFfmpegCapabilities.set(binaryPath, check);
	return check;
}

// Share the Linux binary selection probe with HDR preview generation.
export function getFfmpegFilterNames(binaryPath: string): Promise<ReadonlySet<string>> {
	const key = binaryPathKey(binaryPath);
	const cached = filterProbes.get(key);
	if (cached) return cached;
	const probe = readCommandOutput(binaryPath, ["-hide_banner", "-filters"]).then((output) => {
		const filters = new Set(
			Array.from(
				(output ?? "").matchAll(/^\s*[T.][S.][C.]?\s+(\w+)\s+/gm),
				(match) => match[1],
			),
		);
		if (!filters.size) filterProbes.delete(key);
		return filters;
	});
	filterProbes.set(key, probe);
	return probe;
}

async function checkRecordlyExportSupport(binaryPath: string): Promise<boolean> {
	const encoderList = await readCommandOutput(binaryPath, ["-hide_banner", "-encoders"]);
	const encoders = parseAvailableFfmpegEncoders(encoderList ?? "");

	// Automatic preference must keep software H.264 fallback, audio muxing, and GIF export working.
	if (!["libx264", "aac", "gif", "png", "mjpeg"].every((name) => encoders.has(name))) {
		return false;
	}
	const filters = await getFfmpegFilterNames(binaryPath);
	const supported = ["scale", "palettegen", "paletteuse"].every((name) => filters.has(name));
	if (supported)
		binaryProbes.set(binaryPathKey(binaryPath), {
			result: Promise.resolve(null),
			retry: false,
		});
	return supported;
}

export async function getFfmpegBinaryPath(excludedPath?: string): Promise<string> {
	const override = await resolveFfmpegPathOverride(excludedPath);
	if (override) return override;

	if (process.platform === "linux") {
		const systemBinaries = await findSystemBinaries("ffmpeg", excludedPath);
		const [system] = systemBinaries;
		if (system && (await supportsRecordlyExports(system))) return system;
		return resolveBinaryPath(
			"ffmpeg",
			[loadFfmpegStatic()],
			() => probeSystemBinaries("ffmpeg", systemBinaries),
			excludedPath,
		);
	}

	return resolveBinaryPath(
		"ffmpeg",
		[loadFfmpegStatic()],
		async () => probeSystemBinaries("ffmpeg", await findSystemBinaries("ffmpeg", excludedPath)),
		excludedPath,
	);
}

export function getFfprobeBinaryPath(): Promise<string> {
	// The npm darwin/arm64 probe can be an Intel executable. Prefer the native
	// companion built alongside Recordly's FFmpeg, including for full-frame scans.
	let sourceBuilt: string | null = null;
	if (process.platform === "darwin") {
		sourceBuilt = app.isPackaged
			? path.join(path.dirname(app.getAppPath()), "ffprobe")
			: path.join(app.getAppPath(), "node_modules", "ffmpeg-static", "ffmpeg.ffprobe");
	} else if (process.platform === "linux") {
		sourceBuilt = path.join(
			app.getAppPath(),
			"node_modules",
			"ffmpeg-static",
			"ffprobe-recordly",
		);
	}
	return resolveBinaryPath("ffprobe", [sourceBuilt, loadFfprobeStatic()], async () =>
		probeSystemBinaries("ffprobe", await findSystemBinaries("ffprobe")),
	);
}
