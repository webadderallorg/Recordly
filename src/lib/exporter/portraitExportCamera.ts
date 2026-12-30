import { createCameraSampler } from "@/components/video-editor/videoPlayback/mediaMotion";
import { createPortraitPan } from "@/components/video-editor/videoPlayback/portraitPan";

import type {
	FrameRenderConfig as LegacyConfig,
	LayoutCache as LegacyLayout,
} from "./legacyFrameRendererContext";
import type { FrameRenderConfig, LayoutCache } from "./modernFrameTypes";

// Both export engines use the preview's fixed-step zoom and the pan from
// that exact timestamp, including during a seek or a retimed clip.
export function createPortraitExportCamera() {
	const pan = createPortraitPan();
	const sample = createCameraSampler();
	return (
		layout: LayoutCache | LegacyLayout,
		sprite: { x: number },
		config: FrameRenderConfig | LegacyConfig,
		timeMs: number,
	) => {
		const { maskRect, stageSize } = layout;
		const frameAt = pan(
			maskRect,
			sprite,
			{
				...config,
				clipRegions: config.timelineEffects ? config.clipRegions : undefined,
				sampleSourceTimeMs:
					config.timelineEffects && "sampleSourceTimeMs" in config
						? config.sampleSourceTimeMs
						: undefined,
			},
			timeMs,
		);
		if (!frameAt || !config.zoomRegions.length) return;
		return sample(
			{
				zoomRegions: config.zoomRegions,
				connectZooms: config.connectZooms,
				zoomInDurationMs: config.zoomInDurationMs,
				zoomOutDurationMs: config.zoomOutDurationMs,
				connectedZoomGapMs: config.connectedZoomGapMs,
				connectedZoomDurationMs: config.connectedZoomDurationMs,
				zoomClassicMode: config.zoomClassicMode,
				zoomSmoothness: config.zoomSmoothness,
				cameraSpringStiffnessMultiplier: config.cameraSpringStiffnessMultiplier,
				cameraSpringDampingMultiplier: config.cameraSpringDampingMultiplier,
				cameraSpringMassMultiplier: config.cameraSpringMassMultiplier,
				frameAt,
				sourceCrop: maskRect.portraitSource,
				baseMask: maskRect,
				stageSize,
			},
			timeMs,
		);
	};
}
