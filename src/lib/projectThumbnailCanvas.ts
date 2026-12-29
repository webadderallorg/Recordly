import {
	PROJECT_THUMBNAIL_HEIGHT,
	PROJECT_THUMBNAIL_WIDTH,
	thumbnailContentSize,
} from "./projectThumbnail";

/** Cover the entire card with the composition, preserving its deliberate padding. */
export function captureProjectThumbnailCanvas(
	source: CanvasImageSource,
	width: number,
	height: number,
	rawFrame = false,
): string {
	const canvas = document.createElement("canvas");
	canvas.width = PROJECT_THUMBNAIL_WIDTH;
	canvas.height = PROJECT_THUMBNAIL_HEIGHT;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Thumbnail canvas unavailable");
	if (rawFrame) {
		const available = thumbnailContentSize(canvas.width, canvas.height);
		const fit = Math.min(available.width / width, available.height / height);
		context.fillStyle = "#e9edf5";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(
			source,
			(canvas.width - width * fit) / 2,
			(canvas.height - height * fit) / 2,
			width * fit,
			height * fit,
		);
	} else {
		const scale = Math.max(canvas.width / width, canvas.height / height);
		const cropWidth = canvas.width / scale;
		const cropHeight = canvas.height / scale;
		context.drawImage(
			source,
			(width - cropWidth) / 2,
			(height - cropHeight) / 2,
			cropWidth,
			cropHeight,
			0,
			0,
			canvas.width,
			canvas.height,
		);
	}
	return canvas.toDataURL("image/webp", 0.85);
}
