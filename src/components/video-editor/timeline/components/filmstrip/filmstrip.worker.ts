import {
	CanvasSink,
	EncodedPacketSink,
	Input,
	MATROSKA,
	MP4,
	QTFF,
	UrlSource,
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
		const sink = new CanvasSink(track, {
			width: FRAME_WIDTH,
			height: FRAME_HEIGHT,
			fit: "cover",
			poolSize: 1,
		});
		// Monotonic queries share one decoder and do not replay a GOP for
		// every tile when zoomed in. Let WebCodecs choose the hardware path.
		async function* samples() {
			for (const centerMs of times) {
				const key = toleranceMs
					? await packets.getKeyPacket(centerMs / 1000, { metadataOnly: true })
					: null;
				yield filmstripRepresentativeTime(
					centerMs,
					key ? key.timestamp * 1000 : undefined,
					toleranceMs,
				) / 1000;
			}
		}

		for await (const frame of sink.canvasesAtTimestamps(samples())) {
			if (!frame || !(frame.canvas instanceof OffscreenCanvas))
				throw new Error("Missing frame");
			const blob = await frame.canvas.convertToBlob({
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
