import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
	RecordingImportResult,
	RecordingWebcamSource,
} from "../../../src/types/recordingLibrary";
import { buildMediaUrl, getMediaServerBaseUrl } from "../../mediaServer";
import {
	normalizeCursorTelemetrySamples,
	persistTypingSnapshot,
	writeCursorTelemetry,
} from "../cursor/telemetry";
import { readTypingActivity } from "../cursor/typing";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { probeNativeVideoMetadata } from "../ffmpeg/metadata";
import { rememberApprovedLocalReadPath, resolveApprovedLocalMediaPath } from "../project/manager";
import type { CursorTelemetryPoint, TypingTelemetryPoint } from "../types";
import {
	getRecordingsDir,
	getTelemetryPathForVideo,
	getTypingTelemetryPathForVideo,
} from "../utils";
import { getCompanionAudioStartDelayMs, getUsableCompanionAudioCandidates } from "./diagnostics";
import { listRecordings } from "./library";
import { appendSequenceCursor, sequencePointMapper } from "./sequenceCursor";
import { isLibrarySequenceSource } from "./sequenceSource";
import { composeSequenceWebcam, sequenceWebcamOutputs } from "./sequenceWebcam";

const run = promisify(execFile);
async function ffmpeg(args: string[], signal?: AbortSignal) {
	await run(
		await getFfmpegBinaryPath(),
		["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args],
		{ signal, timeout: 60 * 60 * 1000, maxBuffer: 1024 * 1024, windowsHide: true },
	);
}
async function probe(file: string, signal?: AbortSignal) {
	const meta = await probeNativeVideoMetadata(await getFfmpegBinaryPath(), file, signal);
	return {
		width: meta.width,
		height: meta.height,
		fps: meta.frameRate,
		duration: meta.duration,
		audio: meta.hasAudio,
	};
}
type Format = { width: number; height: number; fps: number };

/** Normalize new media once. Existing sequence video is copied, avoiding generation loss. */
async function normalize(
	file: string,
	out: string,
	format: Format,
	copyVideo: boolean,
	signal?: AbortSignal,
	includeCompanions = true,
) {
	const meta = await probe(file, signal);
	const candidates = includeCompanions ? await getUsableCompanionAudioCandidates(file) : [];
	const companion = candidates[0];
	const system = companion?.usablePaths.includes(companion.systemPath)
		? companion.systemPath
		: null;
	const mic = companion?.usablePaths.includes(companion.micPath) ? companion.micPath : null;
	const args = ["-i", file];
	const filters: string[] = [];
	let input = 1;
	for (const [kind, source] of [
		["system", system],
		["mic", mic],
	] as const) {
		let label: string;
		let delay = 0;
		if (source) {
			args.push("-i", source);
			label = `${input++}:a:0`;
			delay = (await getCompanionAudioStartDelayMs(source)) ?? 0;
		} else if (kind === "system" && meta.audio) {
			label = "0:a:0";
		} else {
			args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
			label = `${input++}:a:0`;
		}
		filters.push(
			`[${label}]aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,asetpts=PTS-STARTPTS,adelay=${Math.round(delay)}:all=1,apad,atrim=duration=${meta.duration}[${kind}]`,
		);
	}
	if (!copyVideo)
		filters.push(
			`[0:v:0]setpts=PTS-STARTPTS,scale=${format.width}:${format.height}:force_original_aspect_ratio=decrease,pad=${format.width}:${format.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${format.fps},format=yuv420p[v]`,
		);
	args.push(
		"-filter_complex",
		filters.join(";"),
		"-map",
		copyVideo ? "0:v:0" : "[v]",
		"-map",
		"[system]",
		"-map",
		"[mic]",
		"-c:v",
		copyVideo ? "copy" : "libx264",
	);
	if (!copyVideo) args.push("-preset", "fast", "-crf", "18");
	args.push("-c:a", "pcm_s16le", "-t", String(meta.duration), out);
	await ffmpeg(args, signal);
}

/** The editor and export share one immutable source, with stable offsets across imports. */
export async function importRecording(
	currentPath: string,
	recordingPath: string,
	currentWebcam?: RecordingWebcamSource,
	signal?: AbortSignal,
): Promise<RecordingImportResult> {
	const entry = (await listRecordings()).find((entry) => entry.path === recordingPath);
	const added = entry?.path ?? (await resolveApprovedLocalMediaPath(recordingPath));
	if (!added) throw new Error("Video is no longer available or has not been selected");
	const current = await resolveApprovedLocalMediaPath(currentPath);
	if (!current) throw new Error("Current video is no longer available");
	const server = getMediaServerBaseUrl();
	if (!server) throw new Error("Media server is not ready");
	const root = path.join(await getRecordingsDir(), ".recordly-media");
	await fs.mkdir(root, { recursive: true });
	const base = await probe(current, signal);
	const format = {
		width: Math.ceil(base.width / 2) * 2,
		height: Math.ceil(base.height / 2) * 2,
		fps: base.fps,
	};
	const id = randomUUID();
	const work = await fs.mkdtemp(path.join(root, "import-"));
	const output = path.join(root, `${id}.mp4`);
	const stem = output.slice(0, -4);
	const outputs = recordingImportOutputs(output);
	try {
		const normalizedBase = path.join(work, "base.mkv");
		const normalizedNew = path.join(work, "new.mkv");
		// Only our own normalized source format may be copied across appends.
		const copyVideo = isLibrarySequenceSource(current);
		await normalize(current, normalizedBase, format, copyVideo, signal);
		await normalize(added, normalizedNew, format, false, signal, Boolean(entry));
		const baseMeta = await probe(normalizedBase, signal);
		const newMeta = await probe(normalizedNew, signal);
		await fs.writeFile(path.join(work, "list.txt"), "file 'base.mkv'\nfile 'new.mkv'\n");
		const combined = path.join(work, "combined.mkv");
		await ffmpeg(
			[
				"-f",
				"concat",
				"-safe",
				"1",
				"-i",
				path.join(work, "list.txt"),
				"-map",
				"0",
				"-c",
				"copy",
				combined,
			],
			signal,
		);
		await ffmpeg(
			[
				"-i",
				combined,
				"-filter_complex",
				"[0:a:0][0:a:1]amix=inputs=2:normalize=0[mix]",
				"-map",
				"0:v:0",
				"-map",
				"[mix]",
				"-c:v",
				"copy",
				"-c:a",
				"aac",
				"-b:a",
				"192k",
				"-movflags",
				"+faststart",
				output,
				"-map",
				"0:a:0",
				"-c:a",
				"pcm_s16le",
				`${stem}.system.wav`,
				"-map",
				"0:a:1",
				"-c:a",
				"pcm_s16le",
				`${stem}.mic.wav`,
			],
			signal,
		);
		const sourceStartMs = Math.round(baseMeta.duration * 1000);
		const durationMs = Math.round(newMeta.duration * 1000);
		const samples: CursorTelemetryPoint[] = [];
		const typing: TypingTelemetryPoint[] = [];
		const telemetrySources = [{ file: current, offset: 0, end: sourceStartMs, meta: base }];
		if (entry)
			telemetrySources.push({
				file: added,
				offset: sourceStartMs,
				end: sourceStartMs + durationMs,
				meta: await probe(added, signal),
			});
		for (const { file, offset, end, meta } of telemetrySources) {
			let points: ReturnType<typeof normalizeCursorTelemetrySamples> = [];
			try {
				points = normalizeCursorTelemetrySamples(
					JSON.parse(await fs.readFile(getTelemetryPathForVideo(file), "utf8")),
				);
			} catch {
				/* Recording may not contain cursor telemetry. */
			}
			appendSequenceCursor(samples, points, meta, format, offset, end);
			let activity: TypingTelemetryPoint[] = [];
			try {
				activity = await readTypingActivity(getTypingTelemetryPathForVideo(file));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT")
					console.warn("Skipping unreadable optional typing activity during import.");
			}
			const mapPoint = sequencePointMapper(meta, format, offset);
			for (const sample of activity) {
				if (sample.timeMs < end - offset) typing.push(mapPoint(sample));
			}
		}
		await writeCursorTelemetry(output, samples);
		try {
			await persistTypingSnapshot(output, typing, sourceStartMs + durationMs);
		} catch {
			// Activity is optional. Remove any partial write without rolling back usable media.
			await fs
				.rm(getTypingTelemetryPathForVideo(output), { force: true })
				.catch(() => console.warn("Could not remove incomplete typing activity."));
			console.warn("Imported recording without typing activity.");
		}
		const webcam = await composeSequenceWebcam(
			current,
			entry ? added : null,
			output,
			work,
			sourceStartMs,
			durationMs,
			currentWebcam,
			signal,
		);
		signal?.throwIfAborted();
		await rememberApprovedLocalReadPath(output);
		return {
			path: output,
			webcam,
			url: buildMediaUrl(server, output),
			sourceStartMs,
			durationMs,
			totalDurationMs: sourceStartMs + durationMs,
		};
	} catch (error) {
		await Promise.all(outputs.map((file) => fs.rm(file, { force: true })));
		throw error;
	} finally {
		await fs.rm(work, { recursive: true, force: true });
	}
}

function recordingImportOutputs(output: string) {
	const stem = output.slice(0, -4);
	return [
		...sequenceWebcamOutputs(output),
		output,
		`${stem}.system.wav`,
		`${stem}.mic.wav`,
		`${output}.cursor.json`,
		getTypingTelemetryPathForVideo(output),
	];
}
export async function discardRecordingImport(output: string) {
	await Promise.all(recordingImportOutputs(output).map((file) => fs.rm(file, { force: true })));
}
