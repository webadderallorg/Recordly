import { calculateOutputDimensions } from "@/lib/exporter/gifExporterConfig";
import {
	type ExportEncodingMode,
	type ExportMp4FrameRate,
	type ExportSettings,
	GIF_SIZE_PRESETS,
	type GifFrameRate,
	type GifSizePreset,
} from "@/lib/exporter/types";
import type { useExportRunner } from "../export/useExportRunner";
import type { useExportSession } from "../export/useExportSession";

const resolutions = {
	"720p": "hd",
	"1080p": "medium",
	"1440p": "good",
	"2160p": "high",
	"4k": "high",
	source: "source",
} as const;
type Start = { kind: "export"; revision: string; outputPath: string } & (
	| {
			format: "mp4";
			resolution: keyof typeof resolutions;
			fps: ExportMp4FrameRate;
			quality: ExportEncodingMode;
	  }
	| { format: "gif"; size: GifSizePreset; fps: GifFrameRate; loop: boolean; optimize: boolean }
	| { format: "wav" | "m4a"; trackId?: string; trackIndex?: number }
);
export type AgentAudioExport = Extract<Start, { format: "wav" | "m4a" }>;
export type AgentExportCommand =
	| Start
	| { kind: "status"; jobId: string }
	| { kind: "cancel"; jobId: string };
type Job = {
	jobId: string;
	runId: number;
	state: "running" | "completed" | "cancelled" | "failed";
	path?: string;
};
type Context = {
	session: Pick<
		ReturnType<typeof useExportSession>,
		| "isExporting"
		| "hasPendingExportSave"
		| "exportRunIdRef"
		| "cancelledExportRunIdRef"
		| "exportProgress"
	>;
	run: ReturnType<typeof useExportRunner>["handleExport"];
	runAudio: (request: AgentAudioExport) => Promise<string | undefined>;
	cancel: () => void;
	canvas: { width: number; height: number };
};
function settingsFor(
	request: Exclude<Start, AgentAudioExport>,
	canvas: Context["canvas"],
): ExportSettings {
	if (request.format === "mp4")
		return {
			format: "mp4",
			quality: resolutions[request.resolution],
			encodingMode: request.quality,
			mp4FrameRate: request.fps,
		};
	return {
		format: "gif",
		gifConfig: {
			...calculateOutputDimensions(
				canvas.width,
				canvas.height,
				request.size,
				GIF_SIZE_PRESETS,
			),
			frameRate: request.fps,
			loop: request.loop,
			sizePreset: request.size,
			optimizeSize: request.optimize,
		},
	};
}

// Keep job identity in the editor so polling survives a new stdio connection.
// Match the runner's own generation before reporting progress or cancelling.
// A replacement export may have been started manually since the last request.
export function createAgentExports() {
	const jobs = new Map<string, Job>();
	return (request: AgentExportCommand, { session, run, runAudio, cancel, canvas }: Context) => {
		const { exportRunIdRef, cancelledExportRunIdRef } = session;
		if (request.kind === "export") {
			if (
				session.isExporting ||
				session.hasPendingExportSave ||
				Array.from(jobs.values()).some(
					(job) => job.state === "running" && job.runId === exportRunIdRef.current,
				)
			)
				return { error: "Finish the current export first." };
			if (!request.outputPath?.endsWith("." + request.format))
				return { error: "Invalid export destination." };
			const jobId = crypto.randomUUID();
			const task =
				request.format === "mp4" || request.format === "gif"
					? run(settingsFor(request, canvas), { agentOutputPath: request.outputPath })
					: runAudio(request);
			// handleExport reserves the run synchronously before draining the preview.
			const job: Job = { jobId, runId: exportRunIdRef.current, state: "running" };
			jobs.set(jobId, job);
			if (jobs.size > 32) jobs.delete(jobs.keys().next().value!);
			void task
				.then((path) => {
					if (job.state !== "running") return;
					if (path === request.outputPath) {
						job.state = "completed";
						job.path = path;
					} else
						job.state =
							cancelledExportRunIdRef.current === job.runId ||
							job.runId !== exportRunIdRef.current
								? "cancelled"
								: "failed";
				})
				.catch(() => {
					if (job.state === "running") job.state = "failed";
				});
			return { jobId, state: job.state, percentage: 0 };
		}
		const job = jobs.get(request.jobId);
		if (!job) return { error: "Unknown or expired export job. Check the original editor." };
		if (job.state === "running" && job.runId !== exportRunIdRef.current)
			job.state = "cancelled";
		const progress = session.exportProgress;
		if (request.kind === "cancel" && job.state === "running") {
			if (progress?.phase === "saving")
				return { error: "Already saving the finished file. Check export_status." };
			if (!session.isExporting)
				return { error: "Export is starting. Check export_status before retrying." };
			cancel();
			job.state = "cancelled";
		}
		return {
			jobId: job.jobId,
			state: job.state,
			path: job.path,
			...(job.state === "running"
				? {
						percentage: progress?.percentage ?? 0,
						phase: progress?.phase ?? "rendering",
						currentFrame: progress?.currentFrame,
						totalFrames: progress?.totalFrames,
						estimatedSeconds: Number.isFinite(progress?.estimatedTimeRemaining)
							? progress?.estimatedTimeRemaining
							: undefined,
					}
				: {}),
			...(job.state === "completed" ? { percentage: 100 } : {}),
			...(job.state === "failed"
				? { message: "Export failed. Check the editor for details." }
				: {}),
		};
	};
}
