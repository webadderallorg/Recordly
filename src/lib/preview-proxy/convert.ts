import {
	BlobSource,
	Conversion,
	getFirstEncodableVideoCodec,
	Input,
	MATROSKA,
	MP4,
	Mp4OutputFormat,
	Output,
	QTFF,
	Quality,
	StreamTarget,
	UrlSource,
	type VideoSample,
	WEBM,
} from "mediabunny";
import { proxyDimensions, proxyVideoBitrate } from "./profile";
import type { ProxyJob, ProxySourceMetadata } from "./transcode";

// Chromium maps PQ/HLG to the destination canvas color space. Mediabunny
// already does this when it resizes a frame, but not on a direct encode.
function sdrPreviewFrame({ width, height }: { width: number; height: number }) {
	let context: OffscreenCanvasRenderingContext2D | null = null;
	return (sample: VideoSample) => {
		const { primaries, transfer, matrix } = sample.colorSpace;
		if (primaries === "bt709" && transfer === "iec61966-2-1" && matrix === "rgb") return sample;
		context ??= new OffscreenCanvas(width, height).getContext("2d", {
			alpha: false,
			colorSpace: "srgb",
		});
		if (!context || context.isContextLost())
			throw new DOMException("SDR canvas unavailable", "NotSupportedError");
		sample.drawWithFit(context, { fit: "contain" });
		return context.canvas;
	};
}

export async function convertPreviewProxy(
	{ source, target, toneMapHdr, profile }: ProxyJob,
	onProgress: (fraction: number) => void,
): Promise<ProxySourceMetadata> {
	const input = new Input({
		formats: [MP4, QTFF, WEBM, MATROSKA],
		source:
			typeof source === "string"
				? new UrlSource(source, {
						getRetryDelay: () => null,
						maxCacheSize: 16 * 1024 * 1024,
					})
				: new BlobSource(source),
	});

	try {
		// Neither the native encoder nor Mediabunny's primary track heuristic
		// knows which audio stream the player selected. Keep the original.
		if ((await input.getAudioTracks()).length > 1)
			throw new DOMException("Multiple preview audio tracks", "NotSupportedError");
		const video = await input.getPrimaryVideoTrack();
		if (!video) throw new DOMException("No video track", "NotSupportedError");
		// This MP4 preview is opaque SDR. Never discard alpha. Prefer native HDR
		// conversion and only use the worker tone mapper on an explicit retry.
		if (await video.canBeTransparent())
			throw new DOMException("Transparent preview source", "NotSupportedError");
		const hdr = await video.hasHighDynamicRange();
		if (hdr && !toneMapHdr)
			throw new DOMException("HDR needs tone mapping", "PreviewProxyHdrError");
		const width = await video.getDisplayWidth();
		const height = await video.getDisplayHeight();
		const size = proxyDimensions(width, height, profile);
		const duration = (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
		if (!Number.isFinite(duration) || duration <= 0) {
			throw new DOMException("Invalid video duration", "NotSupportedError");
		}
		const bitrate = proxyVideoBitrate(duration, profile);
		// Short clips use Mediabunny's resolution-aware target. For the fast
		// profile prefer that lower bitrate to an unrestricted quantizer.
		const quality = new Quality(
			bitrate === undefined
				? { quality: "medium", preferBitrate: profile === "540p" }
				: { bitrate },
		);
		const codec = await getFirstEncodableVideoCodec(["avc", "vp9"], { ...size, quality });
		if (!codec) throw new DOMException("No preview encoder", "NotSupportedError");

		const output = new Output({
			format: new Mp4OutputFormat({ fastStart: false }),
			target: new StreamTarget(target, { chunked: true, chunkSize: 1024 * 1024 }),
		});
		const conversion = await Conversion.init({
			input,
			output,
			tracks: "primary",
			// Keep original (including variable-rate) timestamps, even for an initial gap.
			trim: { start: 0 },
			video: {
				...size,
				fit: "contain",
				codec,
				quality,
				keyFrameInterval: 0.5,
				process: hdr ? sdrPreviewFrame(size) : undefined,
			},
			// Remux AAC / Opus unchanged. Other MP4 audio codecs (e.g. PCM) may not play.
			audio: async (track) => ({
				codec: (await track.getCodec()) === "aac" ? "aac" : "opus",
			}),
			tags: {},
			showWarnings: false,
		});
		// A conversion can still be valid after discarding its only audio or video track.
		if (!conversion.isValid || conversion.discardedTracks.length > 0) {
			throw new DOMException("Unsupported preview tracks", "NotSupportedError");
		}
		conversion.onProgress = onProgress;
		await conversion.execute();
		return { width, height, duration };
	} finally {
		input.dispose();
	}
}
