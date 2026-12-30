import { useEffect, useRef, useSyncExternalStore } from "react";
import {
	getActiveSpotlights,
	getSpotlightDimAlpha,
	getSpotlightHoleStrengths,
	paintSpotlightMask,
	SPOTLIGHT_CORNER_RADIUS,
} from "@/lib/spotlight/spotlightMask";
import { type AnnotationRegion, BASE_PREVIEW_WIDTH } from "./types";
import { scalePreviewBorderRadius } from "./videoPlayback/layoutUtils";
import type { PlaybackViewInput } from "./videoPlayback/PlaybackView";

export function PlaybackSpotlights({
	annotationFrameStore,
	annotationRegions,
	annotationRecordingRect,
	borderRadius,
	overlayRef,
}: Pick<
	PlaybackViewInput,
	| "annotationFrameStore"
	| "annotationRegions"
	| "annotationRecordingRect"
	| "borderRadius"
	| "overlayRef"
>) {
	const { timeMs, transform } = useSyncExternalStore(
		annotationFrameStore.subscribe,
		annotationFrameStore.getSnapshot,
	);
	const { x, y, width, height } = annotationRecordingRect;
	const frame = overlayRef.current;
	const spotlights = getActiveSpotlights(annotationRegions, timeMs);
	if (!width || !height || !spotlights.length) return null;
	return (
		<div
			className="absolute pointer-events-none origin-top-left"
			style={{
				left: x * transform.scale + transform.x,
				top: y * transform.scale + transform.y,
				transform: `scale(${transform.scale})`,
				width,
				height,
			}}
		>
			<SpotlightMaskOverlay
				spotlights={spotlights}
				timeMs={timeMs}
				width={width}
				height={height}
				videoCornerRadius={scalePreviewBorderRadius(
					width,
					height,
					borderRadius,
					frame ? { width: frame.clientWidth, height: frame.clientHeight } : undefined,
				)}
				sceneScale={transform.scale}
			/>
		</div>
	);
}

const MAX_CANVAS_EDGE = 4096;

// Zoom changes continuously. Reuse the backing store between whole zoom levels
// while the parent CSS transform still follows the exact camera pose.
export function spotlightPreviewResolution(
	width: number,
	height: number,
	pixelRatio: number,
	sceneScale: number,
) {
	return Math.min(
		pixelRatio * Math.max(1, Math.ceil(sceneScale)),
		MAX_CANVAS_EDGE / Math.max(width, height),
	);
}

interface SpotlightMaskOverlayProps {
	spotlights: AnnotationRegion[];
	timeMs: number;
	/** Size of the video (recording) rect in unscaled preview pixels. */
	width: number;
	height: number;
	/** Rounded corner radius of the video in unscaled preview pixels. */
	videoCornerRadius: number;
	/** Current scene zoom, used to keep the mask edges sharp while zoomed in. */
	sceneScale: number;
}

/** Dims the preview video outside every active spotlight annotation. */
export function SpotlightMaskOverlay({
	spotlights,
	timeMs,
	width,
	height,
	videoCornerRadius,
	sceneScale,
}: SpotlightMaskOverlayProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx || width <= 0 || height <= 0) return;

		const pixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
		const resolution = spotlightPreviewResolution(width, height, pixelRatio, sceneScale);
		const pixelWidth = Math.max(1, Math.round(width * resolution));
		const pixelHeight = Math.max(1, Math.round(height * resolution));
		if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
			canvas.width = pixelWidth;
			canvas.height = pixelHeight;
		}

		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);

		const strengths = getSpotlightHoleStrengths(spotlights, timeMs);
		ctx.setTransform(resolution, 0, 0, resolution, 0, 0);
		paintSpotlightMask(ctx, {
			area: { x: 0, y: 0, width, height },
			areaRadius: videoCornerRadius,
			holes: spotlights.map((spotlight, index) => ({
				x: (spotlight.position.x / 100) * width,
				y: (spotlight.position.y / 100) * height,
				width: (spotlight.size.width / 100) * width,
				height: (spotlight.size.height / 100) * height,
				strength: strengths[index],
			})),
			holeRadius: SPOTLIGHT_CORNER_RADIUS * (width / BASE_PREVIEW_WIDTH),
			alpha: getSpotlightDimAlpha(spotlights, timeMs),
		});
	}, [spotlights, timeMs, width, height, videoCornerRadius, sceneScale]);

	return (
		<canvas
			ref={canvasRef}
			aria-hidden="true"
			className="absolute left-0 top-0"
			style={{ width, height, pointerEvents: "none" }}
		/>
	);
}
