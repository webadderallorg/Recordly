import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { machine } from "node:os";
import { recordAppProcessDiagnostic } from "../register/exportDiagnostics";

export type MediaTool = "ffmpeg" | "ffprobe";
export type MediaToolSource = "bundled" | "override" | "system" | "selected" | "fallback";

export function mediaToolProcessFailure(error: unknown) {
	const failure =
		error && typeof error === "object"
			? (error as {
					code?: unknown;
					errno?: unknown;
					syscall?: unknown;
					signal?: unknown;
					killed?: unknown;
				})
			: undefined;
	const code = failure?.code;
	const syscall =
		typeof failure?.syscall === "string"
			? failure.syscall.match(/^[a-zA-Z]{1,24}(?=\s|$)/)?.[0]
			: undefined;
	return {
		code:
			typeof code === "string" && /^[A-Z][A-Z0-9_]{0,31}$/.test(code)
				? code
				: typeof code === "number" && Number.isSafeInteger(code)
					? code
					: undefined,
		errno:
			typeof failure?.errno === "number" && Number.isSafeInteger(failure.errno)
				? failure.errno
				: undefined,
		syscall,
		signal:
			typeof failure?.signal === "string" && /^SIG[A-Z0-9]{1,12}$/.test(failure.signal)
				? failure.signal
				: undefined,
		killed: failure?.killed === true,
	};
}

function windowsExecutableEvidence(binaryPath: string) {
	let file: number | undefined;
	let fileBytes: number | undefined;
	try {
		file = openSync(binaryPath, "r");
		fileBytes = fstatSync(file).size;
		const header = Buffer.alloc(64);
		if (readSync(file, header, 0, 64, 0) !== 64 || header.toString("ascii", 0, 2) !== "MZ")
			return { fileBytes, peMachine: "invalid-header" };
		const offset = header.readUInt32LE(0x3c);
		if (offset < header.length || offset > fileBytes - 6)
			return { fileBytes, peMachine: "invalid-header" };
		if (readSync(file, header, 0, 6, offset) !== 6 || header.readUInt32LE(0) !== 0x4550)
			return { fileBytes, peMachine: "invalid-header" };
		return { fileBytes, peMachine: `0x${header.readUInt16LE(4).toString(16)}` };
	} catch {
		return { fileBytes, peMachine: "unreadable" };
	} finally {
		if (file !== undefined) {
			try {
				closeSync(file);
			} catch {
				// Executable inspection must never prevent the fallback.
			}
		}
	}
}

export function recordMediaToolFailure(
	tool: MediaTool,
	stage: "version-probe" | "system-lookup" | "validate-recording",
	source: MediaToolSource,
	failure: ReturnType<typeof mediaToolProcessFailure>,
	binaryPath?: string,
) {
	const executable =
		process.platform === "win32" && binaryPath && failure.syscall === "spawn"
			? windowsExecutableEvidence(binaryPath)
			: undefined;
	void recordAppProcessDiagnostic(
		"warn",
		`[media-tool] ${JSON.stringify({
			tool,
			stage,
			source,
			...failure,
			...executable,
			platform: process.platform,
			processArch: process.arch,
			osArch: machine(),
			libuv: process.versions.uv,
		})}`,
	);
}
