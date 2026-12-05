import { useEffect, useRef, useState } from "react";
import type { ExportSettings } from "@/lib/exporter";

/**
 * Exports a recording made by an auto-video script without any clicks.
 *
 * Once a video is ready in the editor (including its cursor telemetry, which
 * drives automatic zooms), the editor asks the main process whether a script
 * is waiting for this video. If so, it lets automatic zooms settle, exports an
 * MP4 to the requested path, and reports back. For any other video the main
 * process answers null and nothing happens.
 */

/** Wait after zooms appear, so the export includes them. */
const SETTLE_WITH_ZOOMS_MS = 750;
/** Wait when no zooms have appeared yet; late cursor data can still add some. */
const SETTLE_WITHOUT_ZOOMS_MS = 5_000;

/** Tries to claim a video's export this many times before giving up. */
const CLAIM_ATTEMPTS = 3;
const CLAIM_RETRY_MS = 1_000;

type ClaimResponse = {
	requestId: string;
	outputPath: string;
	quality: "medium" | "good" | "high" | "source";
};

type ClaimedRequest = ClaimResponse & { videoSourcePath: string };

type Input = {
	disabled: boolean;
	videoPath: string | null;
	videoSourcePath: string | null;
	loading: boolean;
	isPreviewReady: boolean;
	duration: number;
	error: string | null;
	cursorTelemetrySourcePath: string | null;
	zoomRegionCount: number;
	exportError: string | null;
	handleExport: (settings: ExportSettings) => Promise<unknown> | unknown;
};

type ReadinessInput = Pick<
	Input,
	| "disabled"
	| "videoPath"
	| "videoSourcePath"
	| "loading"
	| "isPreviewReady"
	| "duration"
	| "error"
	| "cursorTelemetrySourcePath"
>;

/** True once the video and its cursor data have loaded, so zooms can be applied. */
export function isReadyForAutoVideoClaim(input: ReadinessInput): input is ReadinessInput & {
	videoSourcePath: string;
} {
	return Boolean(
		!input.disabled &&
			input.videoPath &&
			input.videoSourcePath &&
			!input.loading &&
			!input.error &&
			input.isPreviewReady &&
			input.duration > 0 &&
			input.cursorTelemetrySourcePath === input.videoSourcePath,
	);
}

export function getAutoVideoSettleDelayMs(zoomRegionCount: number) {
	return zoomRegionCount > 0 ? SETTLE_WITH_ZOOMS_MS : SETTLE_WITHOUT_ZOOMS_MS;
}

/**
 * Asks the main process for the export waiting for this video. A failed call,
 * or an empty answer while the file is still being checked, is retried a few
 * times. Stops early once `shouldContinue` turns false. Never rejects.
 */
export async function claimAutoVideoExportWithRetry(
	claim: (videoPath: string) => Promise<ClaimResponse | null>,
	videoPath: string,
	shouldContinue: () => boolean,
	{
		attempts = CLAIM_ATTEMPTS,
		retryMs = CLAIM_RETRY_MS,
		wait = (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms)),
	}: { attempts?: number; retryMs?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<ClaimResponse | null> {
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			const claimed = await claim(videoPath);
			if (claimed) return claimed;
		} catch (claimError) {
			console.warn("[auto-video] Could not check for an automatic export:", claimError);
		}
		if (attempt === attempts) break;
		await wait(retryMs);
		if (!shouldContinue()) break;
	}
	return null;
}

/** Sends the export's outcome and marks the request as answered. */
function reportExport(
	unreported: { current: string | null },
	requestId: string,
	failure: string | null,
) {
	if (unreported.current === requestId) unreported.current = null;
	return window.electronAPI.reportAutoVideoExport(requestId, failure);
}

function describeError(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function useAutoVideoExport(input: Input) {
	const {
		disabled,
		videoPath,
		videoSourcePath,
		loading,
		isPreviewReady,
		duration,
		error,
		cursorTelemetrySourcePath,
		zoomRegionCount,
		exportError,
		handleExport,
	} = input;
	const claimedSources = useRef(new Set<string>());
	const currentSource = useRef(videoSourcePath);
	currentSource.current = videoSourcePath;
	const latestExportError = useRef(exportError);
	latestExportError.current = exportError;
	const [request, setRequest] = useState<ClaimedRequest | null>(null);
	/** The claimed request this editor still owes the main process an answer for. */
	const unreportedRequestId = useRef<string | null>(null);
	const mounted = useRef(true);

	// Closing the editor must not leave the script waiting for an answer.
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			const requestId = unreportedRequestId.current;
			if (!requestId) return;
			unreportedRequestId.current = null;
			void window.electronAPI
				.reportAutoVideoExport(requestId, "The editor closed before the export finished")
				.catch(() => undefined);
		};
	}, []);

	// Ask once per video, after it and its cursor data have loaded.
	useEffect(() => {
		const readiness = {
			disabled,
			videoPath,
			videoSourcePath,
			loading,
			isPreviewReady,
			duration,
			error,
			cursorTelemetrySourcePath,
		};
		if (!isReadyForAutoVideoClaim(readiness) || !videoSourcePath) return;
		if (claimedSources.current.has(videoSourcePath)) return;
		const claim = window.electronAPI?.claimAutoVideoExport;
		if (!claim) return;

		claimedSources.current.add(videoSourcePath);
		const source = videoSourcePath;
		void claimAutoVideoExportWithRetry(
			claim,
			source,
			() => mounted.current && currentSource.current === source,
		).then((claimed) => {
			if (!claimed) return;
			unreportedRequestId.current = claimed.requestId;
			// The claim can finish after the editor unmounted or moved on. Answer
			// right away, or the script would wait for the export timeout.
			const failure = !mounted.current
				? "The editor closed before the export finished"
				: currentSource.current !== source
					? "The editor switched to another video before exporting"
					: null;
			if (failure) {
				void reportExport(unreportedRequestId, claimed.requestId, failure).catch(
					() => undefined,
				);
				return;
			}
			setRequest({ ...claimed, videoSourcePath: source });
		});
	}, [
		disabled,
		videoPath,
		videoSourcePath,
		loading,
		error,
		isPreviewReady,
		duration,
		cursorTelemetrySourcePath,
	]);

	// Let automatic zooms land, then export. New zooms restart the short wait.
	useEffect(() => {
		if (!request) return;
		if (request.videoSourcePath !== videoSourcePath) {
			setRequest(null);
			void reportExport(
				unreportedRequestId,
				request.requestId,
				"The editor switched to another video before exporting",
			).catch(() => undefined);
			return;
		}

		const timer = window.setTimeout(() => {
			setRequest(null);
			void (async () => {
				let failure: string | null = null;
				try {
					await handleExport({
						format: "mp4",
						quality: request.quality,
						encodingMode: "balanced",
						outputPath: request.outputPath,
					});
					// Let the export's final state render so its error (if any) is readable.
					await new Promise((resolve) => window.setTimeout(resolve, 100));
					failure = latestExportError.current;
				} catch (exportFailure) {
					failure = describeError(exportFailure);
				}
				try {
					await reportExport(unreportedRequestId, request.requestId, failure);
				} catch (reportError) {
					console.warn("[auto-video] Could not report the export result:", reportError);
				}
			})();
		}, getAutoVideoSettleDelayMs(zoomRegionCount));
		return () => window.clearTimeout(timer);
	}, [request, videoSourcePath, zoomRegionCount, handleExport]);
}
