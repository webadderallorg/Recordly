import { drawVideoScreenMask, getDeviceFrameGeometry } from "@/components/video-editor/deviceFrame";
import {
	computePaddedLayout,
	scalePreviewBorderRadius,
} from "@/components/video-editor/videoPlayback/layoutUtils";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { LayoutCache } from "./modernFrameTypes";

/** Owns geometry resources for one export renderer. */
export class FrameGeometry {
	constructor(
		private readonly context: Pick<FrameRenderContext, "scene" | "config" | "shadows">,
	) {}

	layoutCache: LayoutCache | null = null;

	updateLayout(): void {
		if (
			!this.context.scene.app ||
			!this.context.scene.videoSprite ||
			!this.context.scene.videoMaskGraphics
		)
			return;

		const {
			width,
			height,
			cropRegion,
			borderRadius = 0,
			padding = 0,
			videoWidth,
			videoHeight,
		} = this.context.config;

		const layout = computePaddedLayout({
			width,
			height,
			padding,
			frameInsets: null,
			deviceFrame: this.context.config.deviceFrame,
			cropRegion,
			videoWidth,
			videoHeight,
		});

		this.context.scene.videoSprite.scale.set(layout.scale);
		this.context.scene.videoSprite.position.set(layout.spriteX, layout.spriteY);

		const scaledBorderRadius = scalePreviewBorderRadius(
			layout.croppedDisplayWidth,
			layout.croppedDisplayHeight,
			borderRadius,
			{ width, height },
		);

		const rect = {
			x: layout.centerOffsetX,
			y: layout.centerOffsetY,
			width: layout.croppedDisplayWidth,
			height: layout.croppedDisplayHeight,
		};
		const orientation = videoWidth <= videoHeight ? "portrait" : "landscape";
		const deviceFrame = this.context.config.deviceFrame;
		const maskRadius = drawVideoScreenMask(
			this.context.scene.videoMaskGraphics,
			deviceFrame,
			rect,
			scaledBorderRadius,
			orientation,
		);
		if (deviceFrame && deviceFrame !== "none")
			this.context.scene.deviceFrameOverlay?.layout(deviceFrame, rect, orientation);

		const frame = getDeviceFrameGeometry(deviceFrame, rect, orientation);
		const shadow = frame?.body ?? rect;
		this.context.shadows.updateVideoShadowLayout({
			maskX: shadow.x,
			maskY: shadow.y,
			maskWidth: shadow.width,
			maskHeight: shadow.height,
			maskRadius: frame?.radius ?? maskRadius,
		});

		this.layoutCache = {
			stageSize: { width, height },
			videoSize: {
				width: videoWidth * cropRegion.width,
				height: videoHeight * cropRegion.height,
			},
			baseScale: layout.scale,
			baseOffset: { x: layout.spriteX, y: layout.spriteY },
			maskRect: {
				x: layout.centerOffsetX,
				y: layout.centerOffsetY,
				width: layout.croppedDisplayWidth,
				height: layout.croppedDisplayHeight,
				sourceCrop: cropRegion,
			},
		};
	}
}
