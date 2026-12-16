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
	WEBM,
} from "mediabunny";
import type { ProxyJob, ProxySourceMetadata } from "./transcode";

/** Fit landscape or portrait footage within 720p, using even encoder dimensions. */
export function proxyDimensions(width: number, height: number) {
	if (![width, height].every((n) => Number.isFinite(n) && n >= 2)) {
		throw new DOMException("Invalid video dimensions", "NotSupportedError");
	}
	const scale = Math.min(1, 1280 / Math.max(width, height), 720 / Math.min(width, height));
	const even = (n: number) =>
		2 * Math.max(1, Math.min(Math.floor(n / 2), Math.round((n * scale) / 2)));
	return { width: even(width), height: even(height) };
}

/** Approximate VBR target, leaving room for two long previews plus copied audio. */
export function proxyVideoBitrate(duration: number): number | undefined {
	if (duration < 30 * 60) return undefined;
	const videoBudgetBits = 8 * 750 * 1024 ** 2;
	return Math.max(300_000, Math.min(1_500_000, Math.floor(videoBudgetBits / duration)));
}

export async function convertPreviewProxy(
	{ source, target }: ProxyJob,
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
		const video = await input.getPrimaryVideoTrack();
		if (!video) throw new DOMException("No video track", "NotSupportedError");
		// This MP4 preview is opaque SDR. Keep the original instead of flattening alpha
		// or silently tone-mapping a project differently from the export.
		if (await video.canBeTransparent())
			throw new DOMException("Transparent preview source", "NotSupportedError");
		if (await video.hasHighDynamicRange())
			throw new DOMException("HDR needs tone mapping", "PreviewProxyHdrError");
		const width = await video.getDisplayWidth();
		const height = await video.getDisplayHeight();
		const size = proxyDimensions(width, height);
		const duration = (await input.getDurationFromMetadata()) ?? (await input.computeDuration());
		if (!Number.isFinite(duration) || duration <= 0) {
			throw new DOMException("Invalid video duration", "NotSupportedError");
		}
		const bitrate = proxyVideoBitrate(duration);
		const quality = new Quality(bitrate === undefined ? "medium" : { bitrate });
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
			video: { ...size, fit: "contain", codec, quality, keyFrameInterval: 0.5 },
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
