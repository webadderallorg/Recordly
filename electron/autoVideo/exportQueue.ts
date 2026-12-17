import os from "node:os";
import path from "node:path";
import type { AutoVideoExportQuality } from "../../src/lib/autoVideo/script";

/**
 * Hands a finished auto-video recording's export to the editor.
 *
 * When a script finishes, the main process cannot export by itself: rendering
 * happens in the editor window once the recording has loaded there. So the
 * runner queues an export request, the editor claims it when it has loaded a
 * video, exports to the requested path, and reports back.
 *
 * The editor only receives the request for a video file created during the
 * script's run, so opening some other project never exports it by mistake.
 */

export interface AutoVideoExportRequest {
	requestId: string;
	outputPath: string;
	quality: AutoVideoExportQuality;
}

export type AutoVideoExportResult =
	| { success: true; path: string }
	| { success: false; error: string };

export interface FileStat {
	birthtimeMs: number;
	mtimeMs: number;
	size: number;
}

export interface ExportQueueDeps {
	stat(filePath: string): Promise<FileStat | null>;
	now?(): number;
}

interface Pending {
	request: AutoVideoExportRequest;
	/** The recording must have been created at or after this time. */
	notBeforeMs: number;
	claimedAtMs: number | null;
	resolve(result: AutoVideoExportResult): void;
	/**
	 * Not running while the recording is still being stopped; then runs until
	 * the editor claims the request; then until the editor reports back.
	 */
	timer: ReturnType<typeof setTimeout> | null;
	claimTimeoutMs: number;
	exportTimeoutMs: number;
}

/**
 * How long the editor has to open the recording, counted from when recording
 * stopped, before the export is abandoned.
 */
export const AUTO_VIDEO_CLAIM_TIMEOUT_MS = 5 * 60 * 1000;
/** How long an export may take once the editor has started it. */
export const AUTO_VIDEO_EXPORT_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** File system timestamps can be slightly coarser than Date.now(). */
const TIMESTAMP_SLACK_MS = 2_000;

export class AutoVideoExportQueue {
	private pending: Pending | null = null;
	private nextId = 1;

	constructor(private readonly deps: ExportQueueDeps) {}

	private now() {
		return this.deps.now?.() ?? Date.now();
	}

	/**
	 * Queues an export for the next recording that opens in the editor. Resolves
	 * when the editor has exported it, or with an error. A newer request
	 * replaces an older one. The wait for the editor starts with
	 * startClaimTimeout(), once the recording has stopped, so a long recording's
	 * finalizing time does not count against it.
	 */
	request(options: {
		outputPath: string;
		quality: AutoVideoExportQuality;
		notBeforeMs: number;
		claimTimeoutMs?: number;
		exportTimeoutMs?: number;
	}): Promise<AutoVideoExportResult> {
		this.finish({ success: false, error: "A newer export replaced this one" });

		return new Promise((resolve) => {
			const requestId = `auto-video-${this.nextId++}`;
			this.pending = {
				request: {
					requestId,
					outputPath: path.resolve(options.outputPath),
					quality: options.quality,
				},
				notBeforeMs: options.notBeforeMs,
				claimedAtMs: null,
				resolve,
				timer: null,
				claimTimeoutMs: options.claimTimeoutMs ?? AUTO_VIDEO_CLAIM_TIMEOUT_MS,
				exportTimeoutMs: options.exportTimeoutMs ?? AUTO_VIDEO_EXPORT_TIMEOUT_MS,
			};
		});
	}

	/** Starts the wait for the editor. Call once the recording has stopped. */
	startClaimTimeout() {
		const pending = this.pending;
		if (!pending || pending.claimedAtMs !== null || pending.timer !== null) return;
		pending.timer = setTimeout(() => {
			if (this.pending === pending && pending.claimedAtMs === null) {
				this.finish({
					success: false,
					error: "The recording did not open in the editor, so it was not exported",
				});
			}
		}, pending.claimTimeoutMs);
	}

	/**
	 * Called by the editor when a video is ready. Returns the export request if
	 * this video was recorded by the waiting script, otherwise null.
	 */
	async claim(videoPath: unknown): Promise<AutoVideoExportRequest | null> {
		const pending = this.pending;
		if (!pending || pending.claimedAtMs !== null) return null;
		if (typeof videoPath !== "string" || !path.isAbsolute(videoPath)) return null;

		const stat = await this.deps.stat(videoPath);
		// Re-check: another claim may have won while the file was being checked.
		if (this.pending !== pending || pending.claimedAtMs !== null) return null;
		if (!stat || stat.size <= 0) return null;
		const createdMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
		if (createdMs < pending.notBeforeMs - TIMESTAMP_SLACK_MS) return null;

		pending.claimedAtMs = this.now();
		if (pending.timer !== null) clearTimeout(pending.timer);
		pending.timer = setTimeout(() => {
			if (this.pending === pending) {
				this.finish({ success: false, error: "The export did not finish in time" });
			}
		}, pending.exportTimeoutMs);
		return pending.request;
	}

	/**
	 * Called by the editor when its export finished or failed. The output file
	 * is checked here, so a failed save is never reported as a success.
	 */
	async report(requestId: unknown, error: unknown): Promise<void> {
		const pending = this.pending;
		if (!pending || pending.request.requestId !== requestId || pending.claimedAtMs === null) {
			return;
		}

		const claimedAtMs = pending.claimedAtMs;
		const outputPath = pending.request.outputPath;
		const stat = await this.deps.stat(outputPath);
		if (this.pending !== pending) return;

		if (stat && stat.size > 0 && stat.mtimeMs >= claimedAtMs - TIMESTAMP_SLACK_MS) {
			this.finish({ success: true, path: outputPath });
			return;
		}
		this.finish({
			success: false,
			error:
				typeof error === "string" && error.trim()
					? error.trim()
					: "The editor could not export the video",
		});
	}

	/** Abandons the waiting export, if any. */
	cancel(reason = "The export was cancelled") {
		this.finish({ success: false, error: reason });
	}

	get hasPending() {
		return this.pending !== null;
	}

	private finish(result: AutoVideoExportResult) {
		const pending = this.pending;
		if (!pending) return;
		this.pending = null;
		if (pending.timer !== null) clearTimeout(pending.timer);
		pending.resolve(result);
	}
}

function twoDigits(value: number) {
	return String(value).padStart(2, "0");
}

/**
 * Where a script's video is saved: the script's `output` (relative to the
 * script's folder, or to the home folder when it starts with "~/"), or next to
 * the script as "<script name> <date time>.mp4".
 */
export function resolveAutoVideoOutputPath(
	scriptPath: string,
	output: string | undefined,
	now = new Date(),
	homeDir = os.homedir(),
): string {
	const folder = path.dirname(path.resolve(scriptPath));
	if (output) {
		// "~/Movies/demo.mp4" means the home folder, as it would in a shell.
		if (output === "~" || output.startsWith("~/")) {
			return path.join(homeDir, output.slice(1));
		}
		return path.resolve(folder, output);
	}
	const baseName = path.basename(scriptPath, path.extname(scriptPath)) || "Auto-video";
	const stamp =
		`${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())} ` +
		`${twoDigits(now.getHours())}.${twoDigits(now.getMinutes())}.${twoDigits(now.getSeconds())}`;
	return path.join(folder, `${baseName} ${stamp}.mp4`);
}
