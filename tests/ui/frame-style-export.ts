import { FRAME_STYLES } from "@/components/video-editor/frameStyle";
import { computePaddedLayout } from "@/components/video-editor/videoPlayback/layoutUtils";
import { FrameRenderer as LegacyRenderer } from "@/lib/exporter/frameRenderer";
import { FrameRenderer as ModernRenderer } from "@/lib/exporter/modernFrameRenderer";

const width = 640;
const height = 360;
const padding = 50;
const cropRegion = { x: 0, y: 0, width: 1, height: 1 };

export async function renderFrameStyles() {
	const source = document.createElement("canvas");
	source.width = width;
	source.height = height;
	const sourceContext = source.getContext("2d")!;
	sourceContext.fillStyle = "#101828";
	sourceContext.fillRect(0, 0, width, height);
	const layout = computePaddedLayout({
		width,
		height,
		padding,
		cropRegion,
		videoWidth: width,
		videoHeight: height,
	});
	const centerX = Math.round(layout.centerOffsetX + layout.croppedDisplayWidth / 2);
	const top = Math.round(layout.centerOffsetY);
	const results = [];
	for (const frameStyle of FRAME_STYLES) {
		const images: ImageData[] = [];
		for (const Renderer of [ModernRenderer, LegacyRenderer]) {
			const renderer = new Renderer({
				width,
				height,
				videoWidth: width,
				videoHeight: height,
				wallpaper: "#3b6ea5",
				zoomRegions: [],
				showShadow: false,
				shadowIntensity: 0,
				backgroundBlur: 0,
				showCursor: false,
				cropRegion,
				padding,
				borderRadius: 12,
				frameStyle,
				preferredRenderBackend: "webgl",
			} as never);
			await renderer.initialize();
			const frame = new VideoFrame(source, { timestamp: 0 });
			await renderer.renderFrame(frame, 0);
			frame.close();
			const output = document.createElement("canvas");
			output.width = width;
			output.height = height;
			output.dataset.case = `${Renderer === ModernRenderer ? "modern" : "legacy"}-${frameStyle}`;
			const context = output.getContext("2d")!;
			context.drawImage(renderer.getCanvas(), 0, 0);
			images.push(context.getImageData(0, 0, width, height));
			document.body.append(output);
			renderer.destroy();
		}
		const pixel = (image: ImageData, distance: number) => {
			const offset = ((top - distance) * width + centerX) * 4;
			return Array.from(image.data.slice(offset, offset + 4));
		};
		let exporterDifference = 0;
		for (let i = 0; i < images[0].data.length; i++)
			exporterDifference = Math.max(
				exporterDifference,
				Math.abs(images[0].data[i] - images[1].data[i]),
			);
		results.push({
			frameStyle,
			exporterDifference,
			// Rows above the video's top edge: 2px sits in a band that touches the
			// video, 5px sits in the detached outline ring, 30px is plain wallpaper.
			near: images.map((image) => pixel(image, 2)),
			outline: images.map((image) => pixel(image, 5)),
			wallpaper: images.map((image) => pixel(image, 30)),
		});
	}
	return results;
}
Object.assign(window, { renderFrameStyles });
