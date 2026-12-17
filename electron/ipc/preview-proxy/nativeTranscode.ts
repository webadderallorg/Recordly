import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	PREVIEW_PROXY_PROFILES,
	type PreviewProxyProfile,
	proxyDimensions,
	proxyVideoBitrate,
} from "../../../src/lib/preview-proxy/profile";
import { createFfmpegMuxProgressHandler } from "../export/nativeVideo/audioProgress";
import { execFileAsync } from "../export/nativeVideo/constants";
import { getFfmpegBinaryPath, getFfmpegFilterNames, getFfprobeBinaryPath } from "../ffmpeg/binary";
import { FFMPEG_BT709_VIDEO_COLOR_ARGS } from "../nativeVideoArgs/constants";
import { getLibx264ModeArgs } from "../nativeVideoArgs/encoding";
import { createPortableHdrFilter, isHdrSource, previewSize, STRIP_HDR } from "./portableHdrFilter";

type NativePreview = {
	/** Resolve synchronously on each subprocess launch, never across an await. */
	getApprovedSource: () => string;
	profile?: PreviewProxyProfile;
	signal: AbortSignal;
	onProgress: (fraction: number) => void;
	write: (chunk: Uint8Array) => Promise<void>;
	reset?: () => Promise<void>;
};

type Metadata = { side_data_list?: { side_data_type?: string; rotation?: number }[] };
type VideoInfo = Metadata & {
	codec_name?: string;
	codec_type?: string;
	sample_aspect_ratio?: string;
	pix_fmt?: string;
	width?: number;
	height?: number;
	color_transfer?: string;
	color_space?: string;
	color_primaries?: string;
	tags?: Record<string, string>;
};

// Do not let a renamed playlist, URL or media manifest open other resources.
const LOCAL_INPUT = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm"];

async function inspectSource(
	ffmpeg: string,
	device: string | undefined,
	{ getApprovedSource, signal }: NativePreview,
) {
	// HDR mastering data can be attached to a frame rather than the container.
	const read = (ffprobe: string) => {
		signal.throwIfAborted();
		return execFileAsync(
			ffprobe,
			[
				"-v",
				"error",
				...LOCAL_INPUT,
				"-read_intervals",
				"%+#4",
				"-show_frames",
				"-show_streams",
				"-show_entries",
				"format=duration:program_version=version",
				"-of",
				"json",
				"-i",
				getApprovedSource(),
			],
			{ signal, timeout: 15_000, maxBuffer: 128 * 1024, windowsHide: true },
		);
	};
	// The bundled ffprobe 4.0 does not expose AV1 mastering side data.
	// Only try the sibling of the trusted Linux FFmpeg, never a renderer path.
	let result;
	if (device && path.isAbsolute(ffmpeg) && path.basename(ffmpeg) === "ffmpeg") {
		const sibling = path.join(path.dirname(ffmpeg), "ffprobe");
		try {
			await access(sibling, constants.X_OK);
			result = await read(sibling);
		} catch {
			signal.throwIfAborted();
		}
	}
	const { stdout } = result ?? (await read(await getFfprobeBinaryPath()));
	const { streams, format, frames, program_version } = JSON.parse(stdout) as {
		program_version?: { version?: string };
		streams?: VideoInfo[];
		frames?: Metadata[];
		format?: { duration?: string };
	};
	const videos = streams?.filter((item) => item.codec_type === "video");
	const video = videos?.[0];
	const audioTracks = streams?.filter((item) => item.codec_type === "audio") ?? [];
	// The HTML player may have enabled a stream other than 0:a:0.
	if (audioTracks.length > 1) throw new Error("Multiple preview audio tracks");
	const audio = audioTracks[0];
	// WebM alpha can be a separate plane even when the pixel format is yuv420p.
	if (
		!video ||
		videos?.length !== 1 ||
		!video.width ||
		!video.height ||
		!video.pix_fmt ||
		!/^(?:yuvj?\d+p|nv12|p010|gbrp\d|gbrp$|rgb24|bgr24|gray)/.test(video.pix_fmt) ||
		Object.entries(video.tags ?? {}).some(
			([key, value]) => key.toLowerCase() === "alpha_mode" && value !== "0",
		)
	)
		throw new Error("Unsupported proxy video");
	const sideData = [video, ...(frames ?? [])].flatMap((item) => item.side_data_list ?? []);
	const mastering = sideData.some((data) => data.side_data_type === "Mastering display metadata");
	const rotated = sideData.some((data) => !!data.rotation) || !!Number(video.tags?.rotate);
	return {
		video,
		duration: Number(format?.duration),
		mastering,
		legacyProbe: program_version?.version?.startsWith("4.0."),
		rotated,
		copyAudio: audio?.codec_name === "opus" || audio?.codec_name === "aac",
	};
}

type SourceInfo = Awaited<ReturnType<typeof inspectSource>>;

function previewFilter(
	video: VideoInfo,
	profile: PreviewProxyProfile,
	vaapi: boolean,
	filters?: ReadonlySet<string>,
) {
	if (vaapi && video.width && video.height) {
		const { width, height } = proxyDimensions(video.width, video.height, profile);
		return [
			`scale_vaapi=w=${width}:h=${height}:format=p010`,
			"tonemap_vaapi=format=nv12:p=bt709:t=bt709:m=bt709",
			STRIP_HDR,
		].join(",");
	}
	if (!isHdrSource(video))
		return `scale=${previewSize(profile)}:flags=bilinear,format=yuv420p,setsar=1`;
	if (filters && (!filters.has("zscale") || !filters.has("tonemap")))
		return createPortableHdrFilter(video, profile);
	// Resize before the expensive floating-point tone map. Never assume
	// untagged input is HDR or simply relabel PQ/HLG pixels as SDR.
	const matrix = video.color_space ? "" : ":min=bt2020nc";
	const primaries = video.color_primaries ? "" : ":pin=bt2020";
	return [
		`zscale=${previewSize(profile)}:filter=bilinear:t=linear:npl=100${matrix}${primaries}`,
		"format=gbrpf32le",
		"zscale=p=bt709",
		"tonemap=tonemap=hable:desat=0",
		"zscale=t=bt709:m=bt709:r=tv",
		"format=yuv420p",
		STRIP_HDR,
		"setsar=1",
	].join(",");
}

async function renderDevice() {
	if (process.platform !== "linux") return;
	const devices = await readdir("/dev/dri").catch(() => []);
	const device = devices.sort().find((name) => /^renderD\d+$/.test(name));
	return device ? `/dev/dri/${device}` : undefined;
}

function conversionArgs(
	source: string,
	{ video, duration, copyAudio }: SourceInfo,
	filter: string,
	profile: PreviewProxyProfile,
	device?: string,
) {
	const threads = String(Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))));
	const bitrate =
		proxyVideoBitrate(duration, profile) ?? PREVIEW_PROXY_PROFILES[profile].nativeBitrate;
	const hdr = isHdrSource(video);
	const decode = device
		? [
				"-hwaccel",
				"vaapi",
				"-hwaccel_device",
				device,
				"-hwaccel_output_format",
				"vaapi",
				"-c:v",
				"av1",
			]
		: ["-threads", threads];
	const encode = device
		? ["-c:v", "h264_vaapi", "-b:v", String(bitrate), "-bf", "0"]
		: [
				...(hdr ? FFMPEG_BT709_VIDEO_COLOR_ARGS : []),
				"-c:v",
				"libx264",
				...getLibx264ModeArgs("fast"),
				"-threads:v",
				threads,
				"-crf",
				"24",
				"-maxrate",
				String(bitrate),
				"-bufsize",
				String(bitrate * 2),
			];
	const audio = copyAudio ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "128k"];
	return [
		"-nostdin",
		"-hide_banner",
		"-loglevel",
		"quiet",
		"-xerror",
		"-progress",
		"pipe:2",
		...decode,
		"-filter_threads",
		threads,
		...LOCAL_INPUT,
		"-i",
		source,
		"-map",
		"0:v:0",
		"-map",
		"0:a:0?",
		"-map_metadata",
		"-1",
		"-map_chapters",
		"-1",
		"-vf",
		filter,
		...encode,
		"-force_key_frames",
		"expr:gte(t,n_forced*0.5)",
		"-fps_mode",
		"passthrough",
		"-enc_time_base:v",
		"-1",
		...audio,
		"-avoid_negative_ts",
		"disabled",
		"-movflags",
		"+delay_moov+frag_keyframe+default_base_moof",
		"-f",
		"mp4",
		"pipe:1",
	];
}

async function streamPreview(
	ffmpeg: string,
	info: SourceInfo,
	{
		getApprovedSource,
		profile = DEFAULT_PREVIEW_PROXY_PROFILE,
		signal,
		onProgress,
		write,
	}: NativePreview,
	device?: string,
) {
	signal.throwIfAborted();
	const filters =
		!device && isHdrSource(info.video) ? await getFfmpegFilterNames(ffmpeg) : undefined;
	const filter = previewFilter(info.video, profile, !!device, filters);
	signal.throwIfAborted();
	// The MP4 goes directly to the owner's quota-checked writer. No renderer
	// copies, arbitrary output paths or full-file buffering.
	const args = conversionArgs(getApprovedSource(), info, filter, profile, device);
	const child = spawn(ffmpeg, args, {
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	const finished = new Promise<boolean>((resolve) => {
		let failed = false;
		child.once("error", () => {
			failed = true;
		});
		child.once("close", (code) => resolve(!failed && code === 0));
	});
	const stop = () => child.kill("SIGKILL");
	// Stop hung drivers even after a partial fragment. Backpressure from
	// the cache writer is not evidence that the hardware stalled.
	let timeout: ReturnType<typeof setTimeout> | undefined;
	let writing = false;
	const watch = () => {
		if (!device || writing || signal.aborted) return;
		clearTimeout(timeout);
		timeout = setTimeout(stop, 15_000);
	};
	watch();
	signal.addEventListener("abort", stop, { once: true });
	child.stderr.on(
		"data",
		createFfmpegMuxProgressHandler(info.duration, ({ ratio }) => {
			watch();
			if (!signal.aborted) onProgress(Math.min(0.99, ratio));
		}),
	);
	let wrote = false;
	try {
		for await (const data of child.stdout) {
			clearTimeout(timeout);
			signal.throwIfAborted();
			writing = true;
			await write(data);
			writing = false;
			wrote = true;
			watch();
		}
		const success = await finished;
		signal.throwIfAborted();
		return { success: success && wrote, wrote };
	} finally {
		clearTimeout(timeout);
		signal.removeEventListener("abort", stop);
		if (child.exitCode === null && child.signalCode === null) stop();
		await finished;
	}
}

export async function runNativePreviewProxy(options: NativePreview): Promise<NativePreviewBackend> {
	const { signal } = options;
	try {
		signal.throwIfAborted();
		const [ffmpeg, device] = await Promise.all([getFfmpegBinaryPath(), renderDevice()]);
		signal.throwIfAborted();
		const info = await inspectSource(ffmpeg, device, options);
		let fallback: NativePreviewBackend["fallback"] = device
			? "vaapi-incompatible"
			: "vaapi-unavailable";
		// Native VAAPI tone mapping needs HDR10 mastering data. Never default
		// to a hardware encode that silently drops the HDR transfer function.
		if (
			device &&
			info.video.codec_name === "av1" &&
			info.video.color_transfer === "smpte2084" &&
			(info.mastering || info.legacyProbe) &&
			!info.rotated &&
			(!info.video.sample_aspect_ratio || info.video.sample_aspect_ratio === "1:1")
		) {
			const attempt = await streamPreview(ffmpeg, info, options, device);
			if (attempt.success) {
				options.onProgress(1);
				return { backend: "ffmpeg-vaapi" };
			}
			// Retry only a failed encoder, never a writer/quota failure or abort.
			// All writes settled and the subprocess closed before resetting.
			if (attempt.wrote) {
				if (!options.reset) throw new Error("Cannot restart preview");
				await options.reset();
			}
			fallback = "vaapi-failed";
		}
		if (!(await streamPreview(ffmpeg, info, options)).success)
			throw new Error("Failed preview");
		options.onProgress(1);
		return { backend: "ffmpeg-cpu", fallback };
	} catch {
		// Subprocess errors may contain local paths or captured metadata.
		signal.throwIfAborted();
		throw new Error("Native preview conversion failed");
	}
}
