import { newDiagnosticId } from "../../shared/operationDiagnostics";
import { PREVIEW_LOAD_QUERY, type PreviewSourceDiagnostics } from "../../shared/previewDiagnostics";
import { getLocalMediaServerPath } from "../localMediaUrl";

// Chromium may append raw media URLs and pipeline details to these status names.
const pipelineStatuses = [
	"DECODER_ERROR_NOT_SUPPORTED",
	"DECODER_ERROR_FAILED",
	"DEMUXER_ERROR_BITSTREAM_CONVERSION_FAILED",
	"DEMUXER_ERROR_COULD_NOT_OPEN",
	"DEMUXER_ERROR_COULD_NOT_PARSE",
	"DEMUXER_ERROR_NO_SUPPORTED_STREAMS",
	"PIPELINE_ERROR_ABORT",
	"PIPELINE_ERROR_DECODE",
	"PIPELINE_ERROR_HARDWARE_CONTEXT_RESET",
	"PIPELINE_ERROR_INITIALIZATION_FAILED",
	"PIPELINE_ERROR_NETWORK",
	"PIPELINE_ERROR_READ",
];
const networkErrors = [
	"ERR_ACCESS_DENIED",
	"ERR_BLOCKED_BY_CLIENT",
	"ERR_BLOCKED_BY_RESPONSE",
	"ERR_CONNECTION_CLOSED",
	"ERR_CONNECTION_REFUSED",
	"ERR_CONNECTION_RESET",
	"ERR_CONTENT_LENGTH_MISMATCH",
	"ERR_FILE_NOT_FOUND",
	"ERR_INCOMPLETE_CHUNKED_ENCODING",
	"ERR_INVALID_RESPONSE",
	"ERR_REQUEST_RANGE_NOT_SATISFIABLE",
	"ERR_TIMED_OUT",
];
const maxFailures = 6;
type RecoveryStatus = "refreshing" | "same-url" | "changed-url" | "refresh-failed" | "cancelled";
type PreviewFailure = {
	loadId: string;
	timestamp: string;
	transport: string;
	code?: number;
	pipeline: string;
	networkError?: string;
	readyState: number;
	networkState: number;
	loadedMetadata: boolean;
	loadedData: boolean;
	recovery?: RecoveryStatus;
	sourceStatus: "not-applicable" | "pending" | "unavailable" | "captured";
	source?: PreviewSourceDiagnostics;
};

const failures = new Map<string, PreviewFailure>();
const pending = new Set<Promise<void>>();

export function createPreviewLoad(source: string) {
	const loadId = newDiagnosticId();
	let url = source;
	let transport = source.match(/^(https?|file|blob|data):/i)?.[1].toLowerCase() ?? "relative";
	if (getLocalMediaServerPath(source)) {
		transport = "local-media-server";
		const local = new URL(source);
		local.searchParams.set(PREVIEW_LOAD_QUERY, loadId);
		url = local.href;
	}
	return { loadId, url, transport, loadedMetadata: false, loadedData: false };
}

/** Keep the failure even if console entries and ordinary operation history roll over. */
export function recordPreviewFailure(
	load: ReturnType<typeof createPreviewLoad>,
	video: HTMLVideoElement,
) {
	const existing = failures.get(load.loadId);
	if (existing) return existing;
	const error = video.error;
	const statusTokens = error?.message?.slice(0, 512).match(/\b[A-Z][A-Z0-9_]+\b/g) ?? [];
	const failure: PreviewFailure = {
		loadId: load.loadId,
		timestamp: new Date().toISOString(),
		transport: load.transport,
		code: error && [1, 2, 3, 4].includes(error.code) ? error.code : undefined,
		pipeline: statusTokens.find((token) => pipelineStatuses.includes(token)) ?? "unknown",
		networkError: statusTokens.find((token) => networkErrors.includes(token)),
		readyState: video.readyState,
		networkState: video.networkState,
		loadedMetadata: load.loadedMetadata,
		loadedData: load.loadedData,
		sourceStatus: "not-applicable",
	};
	failures.set(load.loadId, failure);
	if (failures.size > maxFailures) {
		const oldest = failures.keys().next().value;
		if (oldest !== undefined) failures.delete(oldest);
	}

	if (load.transport === "local-media-server" || load.transport === "file") {
		const inspect = window.electronAPI?.inspectMediaPreview;
		failure.sourceStatus = inspect ? "pending" : "unavailable";
		if (inspect) {
			const task = Promise.resolve()
				.then(() => inspect(load.url))
				.then(
					(result) => {
						failure.sourceStatus = result.success ? "captured" : "unavailable";
						if (result.success) failure.source = result.evidence;
					},
					() => {
						failure.sourceStatus = "unavailable";
					},
				);
			pending.add(task);
			void task.finally(() => pending.delete(task));
		}
	}
	return failure;
}

export function recordPreviewRecovery(loadId: string | undefined, recovery: RecoveryStatus) {
	const failure = loadId ? failures.get(loadId) : undefined;
	if (failure) failure.recovery = recovery;
}

export function recentPreviewFailures() {
	return failures.size ? [...failures.values()] : undefined;
}

export async function waitForPreviewDiagnostics() {
	await Promise.allSettled([...pending]);
}
