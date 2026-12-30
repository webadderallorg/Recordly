import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { PreviewFileProbe } from "../src/shared/previewDiagnostics";
import { getFfprobeBinaryPath } from "./ipc/ffmpeg/binary";

const run = promisify(execFile);
const demuxers = new Map([
	[".mp4", "mov"],
	[".mov", "mov"],
	[".m4a", "mov"],
	[".webm", "matroska"],
	[".mkv", "matroska"],
]);
const videoCodecs = ["h264", "hevc", "av1", "vp8", "vp9", "mpeg4", "mjpeg", "prores"];
const audioCodecs = ["aac", "opus", "vorbis", "mp3", "flac", "pcm_s16le", "pcm_s24le"];
const profiles = [
	"Baseline",
	"Constrained Baseline",
	"Main",
	"High",
	"High 10",
	"High 4:2:2",
	"High 4:4:4 Predictive",
	"Main 10",
	"Main Still Picture",
	"Professional",
	"Profile 0",
	"Profile 1",
	"Profile 2",
	"Profile 3",
];
const pixelFormats = [
	"yuv420p",
	"yuv420p10le",
	"yuv420p12le",
	"yuv422p",
	"yuv422p10le",
	"yuv444p",
	"yuv444p10le",
	"nv12",
	"p010le",
	"bgra",
	"rgb24",
];

function allowed(value: unknown, choices: string[]): string {
	return typeof value === "string" && choices.includes(value) ? value : "other";
}

function dimension(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65_536
		? value
		: undefined;
}

export async function probePreviewFile(
	filePath: string,
	signal: AbortSignal,
): Promise<PreviewFileProbe> {
	if (signal.aborted) return { status: "timed-out" };
	const demuxer = demuxers.get(path.extname(filePath).toLowerCase());
	if (!demuxer) return { status: "skipped", reason: "container-not-probed" };
	let binary: string;
	try {
		binary = await getFfprobeBinaryPath();
	} catch {
		return { status: "unavailable", reason: "ffprobe-unavailable" };
	}
	if (signal.aborted) return { status: "timed-out" };
	try {
		// Force the demuxer to avoid opening playlists or external media references.
		const { stdout } = await run(
			binary,
			[
				"-v",
				"error",
				"-protocol_whitelist",
				"file",
				"-f",
				demuxer,
				"-show_entries",
				"stream=codec_type,codec_name,profile,pix_fmt,width,height",
				"-of",
				"json",
				"-i",
				filePath,
			],
			{ signal, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true },
		);
		const { streams } = JSON.parse(stdout) as {
			streams?: Array<Record<string, unknown>>;
		};
		const video = streams?.find((stream) => stream.codec_type === "video");
		const audio = streams?.find((stream) => stream.codec_type === "audio");
		if (!video) return { status: "failed", reason: "no-video-stream" };
		return {
			status: "parsed",
			video: {
				codec: allowed(video.codec_name, videoCodecs),
				profile: allowed(video.profile, profiles),
				pixelFormat: allowed(video.pix_fmt, pixelFormats),
				width: dimension(video.width),
				height: dimension(video.height),
			},
			audioCodec: audio ? allowed(audio.codec_name, audioCodecs) : undefined,
		};
	} catch (error) {
		const failure = error as { stderr?: string };
		if (signal.aborted) return { status: "timed-out" };
		const stderr = typeof failure.stderr === "string" ? failure.stderr : "";
		return {
			status: "failed",
			reason: /moov atom not found/i.test(stderr)
				? "missing-movie-box"
				: /invalid data/i.test(stderr)
					? "invalid-container-data"
					: "ffprobe-failed",
		};
	}
}
