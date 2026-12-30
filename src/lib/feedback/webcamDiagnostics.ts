export type WebcamStartupCaller = "preview" | "recording" | "device-labels";

const MAX_WEBCAM_STARTS = 8;
const errorNames = [
	"AbortError",
	"InvalidStateError",
	"NotAllowedError",
	"NotFoundError",
	"NotReadableError",
	"NotSupportedError",
	"OverconstrainedError",
	"SecurityError",
	"TimeoutError",
	"TypeError",
];
const constraintNames = ["deviceId", "width", "height", "frameRate"];
const permissionStates = ["granted", "denied", "not-determined", "restricted", "unknown"];

type ResolutionAttempt = {
	width: number;
	height: number;
	outcome: "applied" | "retained-initial" | "reopen-initial";
	errorName?: string;
};

type WebcamStartup = {
	timestamp: string;
	caller?: WebcamStartupCaller;
	selection: "default" | "explicit";
	requested: { width: number; height: number; idealFrameRate: number; maxFrameRate: number };
	activeStreams: number;
	pendingOpens: number;
	outcome: "pending" | "succeeded" | "failed";
	elapsedMs?: number;
	settings?: { width?: number; height?: number; frameRate?: number };
	resolutionAttempt?: ResolutionAttempt;
	nativeModeRetryAfter?: string;
	defaultCameraRetryAfter?: string;
	errorName?: string;
	failedConstraint?: string;
	osPermission?: string;
	visibleVideoInputs?: number;
	selectedCameraVisible?: boolean;
};

const starts: { event: WebcamStartup; inspection?: Promise<unknown> }[] = [];

function startupErrorName(error: unknown) {
	const details = error as { name?: unknown } | null | undefined;
	return errorNames.find((name) => name === details?.name) ?? "unknown";
}

export function beginWebcamStartup(
	context: Pick<WebcamStartup, "caller" | "requested" | "activeStreams" | "pendingOpens">,
	deviceId: string | undefined,
) {
	const startedAt = performance.now();
	const event: WebcamStartup = {
		...context,
		timestamp: new Date().toISOString(),
		selection: deviceId ? "explicit" : "default",
		outcome: "pending",
	};
	const entry: (typeof starts)[number] = { event };
	starts.push(entry);
	if (starts.length > MAX_WEBCAM_STARTS) starts.shift();

	return {
		nativeModeRetry(error: unknown) {
			event.nativeModeRetryAfter = startupErrorName(error);
		},
		defaultCameraRetry(error: unknown) {
			event.defaultCameraRetryAfter = startupErrorName(error);
			event.selectedCameraVisible = false;
		},
		resolutionAttempt(
			target: Pick<ResolutionAttempt, "width" | "height">,
			outcome: ResolutionAttempt["outcome"],
			error?: unknown,
		) {
			event.resolutionAttempt = {
				...target,
				outcome,
				errorName: error === undefined ? undefined : startupErrorName(error),
			};
		},
		succeeded(stream: MediaStream) {
			event.outcome = "succeeded";
			event.elapsedMs = Math.round(performance.now() - startedAt);
			try {
				const settings = stream.getVideoTracks?.()[0]?.getSettings?.();
				if (settings) {
					const { width, height, frameRate } = settings;
					event.settings = { width, height, frameRate };
				}
			} catch {
				// Optional diagnostics must not interrupt a working camera stream.
			}
		},
		failed(error: unknown) {
			event.outcome = "failed";
			event.elapsedMs = Math.round(performance.now() - startedAt);
			const details = error as { constraint?: unknown } | null | undefined;
			event.errorName = startupErrorName(error);
			event.failedConstraint = constraintNames.find(
				(name) =>
					name === details?.constraint && event.errorName === "OverconstrainedError",
			);
			// These read-only checks run after failure, without opening another camera stream.
			entry.inspection = Promise.allSettled([
				Promise.resolve().then(async () => {
					const status = await window.electronAPI?.getMediaPermissionStatus?.(true);
					if (status?.success)
						event.osPermission = permissionStates.find(
							(state) => state === status.camera,
						);
				}),
				Promise.resolve().then(async () => {
					const devices = await navigator.mediaDevices?.enumerateDevices?.();
					if (!devices) return;
					const videoInputs = devices.filter((device) => device.kind === "videoinput");
					event.visibleVideoInputs = videoInputs.length;
					if (!deviceId) return;
					if (videoInputs.some((device) => device.deviceId === deviceId)) {
						event.selectedCameraVisible = true;
					} else if (videoInputs.every((device) => device.deviceId)) {
						event.selectedCameraVisible = false;
					}
				}),
			]);
		},
	};
}

export function recentWebcamStarts() {
	return starts.length ? starts.map(({ event }) => event) : undefined;
}

export async function waitForWebcamDiagnostics() {
	await Promise.all(starts.map(({ inspection }) => inspection));
}
