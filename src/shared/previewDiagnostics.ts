export const PREVIEW_LOAD_QUERY = "previewLoad";

export function isPreviewLoadId(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{16}$/.test(value);
}

const fileSystemCodes = new Set([
	"EACCES",
	"EBUSY",
	"EIO",
	"EMFILE",
	"ENODEV",
	"ENOENT",
	"ENOTDIR",
	"EPERM",
	"ESTALE",
	"ETIMEDOUT",
]);

export function previewFileSystemCode(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && fileSystemCodes.has(code) ? code : "unknown";
}

export type PreviewHttpRequest = {
	method: "GET" | "HEAD" | "OPTIONS";
	rangeRequested: boolean;
	outcome:
		| "pending"
		| "origin-denied"
		| "path-resolution-failed"
		| "path-not-approved"
		| "not-a-file"
		| "preflight"
		| "empty-file"
		| "range-unsatisfiable"
		| "full"
		| "partial"
		| "request-failed"
		| "read-failed";
	status?: number;
	completion?: "finished" | "client-closed";
	fileBytes?: number;
	contentType?: string;
	contentStart?: number;
	contentEnd?: number;
	fileSystemCode?: string;
};

export type PreviewFileProbe = {
	status: "parsed" | "skipped" | "failed" | "timed-out" | "unavailable";
	reason?: string;
	fileBytes?: number;
	contentType?: string;
	video?: {
		codec: string;
		profile: string;
		pixelFormat: string;
		width?: number;
		height?: number;
	};
	audioCodec?: string;
};

export type PreviewSourceDiagnostics = {
	requests: PreviewHttpRequest[];
	file: PreviewFileProbe;
};
