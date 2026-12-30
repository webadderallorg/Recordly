import {
	EncodedPacketSink,
	Input,
	MATROSKA,
	MP4,
	QTFF,
	UrlSource,
	VideoSampleSink,
	WEBM,
} from "mediabunny";
import { filmstripRepresentativeTime } from "../../core/filmstrip";
import type { FilmstripRequest } from "./filmstripWorker";
import { FRAME_HEIGHT, FRAME_QUALITY, FRAME_WIDTH, readFrame } from "./frameEncoding";

async function decode({ url, times, toleranceMs }: FilmstripRequest) {
	const input = new Input({
		formats: [MP4, QTFF, WEBM, MATROSKA],
		source: new UrlSource(url, {
			maxCacheSize: 8 * 1024 * 1024,
			parallelism: 1,
			getRetryDelay: () => null,
		}),
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error("Missing video track");
		const packets = new EncodedPacketSink(track);
		const sink = new VideoSampleSink(track);
		// Read back one tiny JPEG per frame. A single fitted draw avoids the
		// intermediate full-resolution mipmap canvases in CanvasSink.
		const canvas = new OffscreenCanvas(FRAME_WIDTH, FRAME_HEIGHT);
		const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
		if (!context) throw new Error("Missing filmstrip context");
		context.imageSmoothingQuality = "high";
		context.globalCompositeOperation = "copy"; // Never blend transparent samples over earlier tiles.
		// Monotonic queries share one decoder and do not replay a GOP for
		// every tile when zoomed in. Let WebCodecs choose the hardware path.
		async function* samples() {
			for (const [index, centerMs] of times.entries()) {
				const tolerance = Array.isArray(toleranceMs)
					? (toleranceMs[index] ?? 0)
					: toleranceMs;
				const key = tolerance
					? await packets.getKeyPacket(centerMs / 1000, { metadataOnly: true })
					: null;
				yield filmstripRepresentativeTime(
					centerMs,
					key ? key.timestamp * 1000 : undefined,
					tolerance,
				) / 1000;
			}
		}

		for await (const frame of sink.samplesAtTimestamps(samples())) {
			if (!frame) throw new Error("Missing frame");
			try {
				frame.drawWithFit(context, { fit: "cover" });
			} finally {
				frame.close();
			}
			const blob = await canvas.convertToBlob({
				type: "image/jpeg",
				quality: FRAME_QUALITY,
			});
			self.postMessage(await readFrame(blob));
		}
	} finally {
		input.dispose();
	}
}

self.onmessage = ({ data }: MessageEvent<FilmstripRequest>) => {
	void decode(data).catch(() => self.postMessage(null));
};
