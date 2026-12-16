import { SourceRedactionCanvas, type SourceRedactionOptions } from "@/lib/exporter/sourceRedaction";

/** Keep crop and privacy masks even when Pixi cannot create a GPU context. */
export function createBasicPreview(
	canvas: HTMLCanvasElement,
	video: HTMLVideoElement,
	redaction = new SourceRedactionCanvas(),
) {
	const context = canvas.getContext("2d");
	if (!context) throw new Error("2D recording preview unavailable");
	return {
		draw(options: Omit<SourceRedactionOptions, "width" | "height">) {
			// Never leave stale, potentially unmasked pixels visible during a seek or failed mask edit.
			context.clearRect(0, 0, canvas.width, canvas.height);
			const { videoWidth: width, videoHeight: height } = video;
			if (
				video.seeking ||
				video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
				!width ||
				!height
			)
				return false;
			const crop = options.cropRegion;
			const source = redaction.render(video, { ...options, width, height }) ?? video;
			const w = Math.max(1, Math.round(width * crop.width));
			const h = Math.max(1, Math.round(height * crop.height));
			if (canvas.width !== w) canvas.width = w;
			if (canvas.height !== h) canvas.height = h;
			context.drawImage(
				source,
				crop.x * width,
				crop.y * height,
				crop.width * width,
				crop.height * height,
				0,
				0,
				w,
				h,
			);
			return true;
		},
		dispose() {
			context.clearRect(0, 0, canvas.width, canvas.height);
			redaction.dispose();
		},
	};
}
