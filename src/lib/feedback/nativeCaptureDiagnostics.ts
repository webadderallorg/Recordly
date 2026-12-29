import type { NativeCaptureDiagnostics } from "../../../electron/ipc/types";

const backends = [
	"windows-wgc",
	"mac-screencapturekit",
	"linux-portal",
	"browser-store",
	"ffmpeg",
] as const;
const phases = ["availability", "start", "stop", "mux"] as const;
const sourceTypes = ["screen", "window", "area", "unknown"] as const;
const stopStages = [
	"request-helper-stop",
	"wait-for-helper",
	"move-recording",
	"validate-recording",
	"recover-recording",
	"complete",
] as const;
const helperStageNames = [
	"pausing",
	"paused",
	"resuming",
	"recording",
	"closing capture",
	"detaching frame delivery",
	"waiting for frame callback",
	"closing capture session",
	"closing frame pool",
	"stopping audio",
	"stopping system audio",
	"stopping microphone",
	"draining encoder",
	"padding final video",
	"finalizing video",
	"exiting",
] as const;
const signals = ["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT", "SIGSEGV", "SIGBREAK"] as const;
const recoveries = ["waiting-for-close", "recovered", "unrecoverable"] as const;
const helperStopRequests = ["command", "pipe-closed"] as const;
const diagnosticIssues = {
	"stop-timeout": /timed out waiting for native .*capture to stop/i,
	"start-timeout": /timed out waiting for native .*capture to start/i,
	"window-unavailable": /(?:invalid window handle|selected window is no longer)/i,
	"capture-interrupted": /^(?:CAPTURE_INTERRUPTED:|Recording interrupted\.)/im,
	"resume-frame-encode-failed":
		/^CAPTURE_INTERRUPTED: Could not encode queued window frames\r?$/m,
	"wgc-session-failed": /^CAPTURE_INTERRUPTED: WGC capture session failed during recording\r?$/m,
	"no-video-frames": /^ERROR: No video frames were captured before stop\r?$/m,
	"audio-unavailable":
		/^(?:SYSTEM_AUDIO_CAPTURE_UNAVAILABLE|MICROPHONE_CAPTURE_UNAVAILABLE|WARNING: Failed to initialize WASAPI (?:mic capture|loopback))\r?$/m,
	"wgc-start-failed":
		/^ERROR: Failed to (?:initialize WGC(?: window)? capture session|start WGC capture)\r?$/m,
	"encoder-initialize-failed": /^ERROR: Failed to initialize Media Foundation encoder\r?$/m,
	"encoder-finalize-failed": /^ERROR: Failed to finalize Media Foundation encoder\r?$/m,
	"video-invalid":
		/Recorded output (?:is empty|is too small|could not be decoded|does not contain a readable video stream|has an invalid duration)/i,
	"video-invalid-container": /\bmoov atom not found\b/i,
} as const;
const systemErrors = [
	"EACCES",
	"EBUSY",
	"EIO",
	"ENOENT",
	"ENOSPC",
	"EPERM",
	"EPIPE",
	"ERR_STREAM_DESTROYED",
	"ERR_STREAM_WRITE_AFTER_END",
] as const;
const systemErrorPattern = new RegExp("\\b(?:" + systemErrors.join("|") + ")\\b", "g");
const helperErrorOperations = [
	"D3D11CreateDevice",
	"query ID3D11Multithread",
	"CreateForMonitor",
	"CreateForWindow",
	"recreate WGC frame pool after resize",
	"initialize COM on encoder thread",
	"MFStartup",
	"MFCreateSinkWriterFromURL",
	"AddStream",
	"SetInputMediaType",
	"BeginWriting",
	"WriteSample",
	"SinkWriter Finalize",
] as const;
const MAX_HELPER_OUTPUT = 16_384;
const MAX_HELPER_EVENTS = 8;
export const NATIVE_CAPTURE_HISTORY_LIMIT = 12;
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function pick<const T extends string>(value: unknown, choices: readonly T[]) {
	return choices.find((choice) => choice === value);
}

function pickList<const T extends string>(value: unknown, choices: readonly T[]) {
	return Array.isArray(value)
		? value.slice(-MAX_HELPER_EVENTS).flatMap((item) => pick(item, choices) ?? [])
		: [];
}

function boolean(value: unknown) {
	return typeof value === "boolean" ? value : undefined;
}

function integer(value: unknown, min = 0) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= min
		? value
		: undefined;
}

/** Validate records read after a restart and exclude all free-form fields. */
export function parseNativeCaptureSupportEvent(input: unknown) {
	if (!input || typeof input !== "object") return;
	const value = input as Record<string, unknown>;
	const { timestamp, appRunId } = value;
	const backend = pick(value.backend, backends);
	const phase = pick(value.phase, phases);
	if (
		!backend ||
		!phase ||
		typeof timestamp !== "string" ||
		!isoTimestamp.test(timestamp) ||
		!Number.isFinite(Date.parse(timestamp)) ||
		typeof appRunId !== "string" ||
		!/^[a-f0-9]{16}$/.test(appRunId)
	)
		return;
	const helperErrors = Array.isArray(value.helperErrors)
		? value.helperErrors.slice(-MAX_HELPER_EVENTS).flatMap((error: unknown) => {
				if (!error || typeof error !== "object") return [];
				const { operation, hresult } = error as Record<string, unknown>;
				const name = pick(operation, helperErrorOperations);
				if (!name || typeof hresult !== "string" || !/^0x[0-9a-f]{1,8}$/i.test(hresult))
					return [];
				return [{ operation: name, hresult: hresult.toLowerCase() }];
			})
		: [];
	const stages = pickList(value.helperStages, helperStageNames);
	const issues = pickList(value.issues, Object.keys(diagnosticIssues));
	const codes = pickList(value.systemErrors, systemErrors);
	return {
		timestamp,
		appRunId,
		backend,
		phase,
		sourceType: pick(value.sourceType, sourceTypes),
		osRelease:
			typeof value.osRelease === "string" &&
			/^\d{1,5}(?:\.\d{1,6}){0,4}$/.test(value.osRelease)
				? value.osRelease
				: undefined,
		supported: boolean(value.supported),
		helperExists: boolean(value.helperExists),
		fileSizeBytes: integer(value.fileSizeBytes),
		hasError: boolean(value.hasError),
		stopStage: pick(value.stopStage, stopStages),
		stopElapsedMs: integer(value.stopElapsedMs),
		helperClosed: boolean(value.helperClosed),
		helperKillRequested: boolean(value.helperKillRequested),
		helperExitCode: integer(value.helperExitCode, -2_147_483_648),
		helperSignal: pick(value.helperSignal, signals),
		helperStopRequest: pick(value.helperStopRequest, helperStopRequests),
		recovery: pick(value.recovery, recoveries),
		helperStages: stages.length ? stages : undefined,
		issues: issues.length ? issues : undefined,
		systemErrors: codes.length ? codes : undefined,
		helperErrors: helperErrors.length ? helperErrors : undefined,
	};
}

export type NativeCaptureSupportEvent = NonNullable<
	ReturnType<typeof parseNativeCaptureSupportEvent>
>;

export function readWindowsCaptureHelperStages(output: string) {
	const prefix = "WGC_STAGE: ";
	return output
		.slice(-MAX_HELPER_OUTPUT)
		.split(/\r?\n/)
		.flatMap((line) =>
			line.startsWith(prefix)
				? (pick(line.slice(prefix.length), helperStageNames) ?? [])
				: [],
		)
		.slice(-MAX_HELPER_EVENTS);
}

/** Extract fixed evidence from helper output. Titles, paths, IDs and unknown text stay local. */
export function makeNativeCaptureSupportEvent(input: NativeCaptureDiagnostics, appRunId: string) {
	const output = input.processOutput?.slice(-MAX_HELPER_OUTPUT) ?? "";
	const error = input.error?.slice(0, MAX_HELPER_OUTPUT) ?? "";
	const evidence = [output, error].join("\n");
	const helperErrors = new Map<string, { operation: string; hresult: string }>();
	for (const line of output.split(/\r?\n/)) {
		const fault = /^ERROR: (?:Failed to )?(.+?)(?: failed)?: (0x[0-9a-f]{1,8})$/i.exec(line);
		if (fault && pick(fault[1], helperErrorOperations)) {
			helperErrors.delete(line);
			helperErrors.set(line, { operation: fault[1], hresult: fault[2] });
		}
	}
	const issues = Object.entries(diagnosticIssues)
		.filter(([, pattern]) => pattern.test(evidence))
		.map(([issue]) => issue);
	return parseNativeCaptureSupportEvent({
		...input,
		appRunId,
		hasError: Boolean(input.error),
		helperStages: readWindowsCaptureHelperStages(output),
		helperStopRequest: /^WGC_STOP_REQUEST: (command|pipe-closed)\r?$/m.exec(output)?.[1],
		helperErrors: [...helperErrors.values()],
		issues,
		systemErrors: [...new Set(error.match(systemErrorPattern))],
	});
}
