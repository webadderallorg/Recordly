import { isCinematicZoomMotion } from "../cursorMotionPresets";
import type { CropRegion, CursorTelemetryPoint, ZoomFocus, ZoomRegion } from "../types";
import { ZOOM_DEPTH_SCALES } from "../types";
import { DEFAULT_FOCUS } from "./constants";
import {
	type CursorFollowCameraState,
	computeCursorFollowFocus,
	createCursorFollowCameraState,
	resetCursorFollowCamera,
	SNAP_TO_EDGES_RATIO_AUTO,
} from "./cursorFollowCamera";
import { findDominantRegion } from "./zoomRegionUtils";

export type SceneZoomTarget = {
	scale: number;
	focus: ZoomFocus;
	progress: number;
	connected?: boolean;
	cinematic?: boolean;
	automatic?: boolean;
	/** Portrait mouse-follow: cameraTransform fills the portrait stage. */
	portraitFollow?: boolean;
};

/**
 * Nominal zoom that turns a 16:9 recording into a full-bleed 9:16 crop
 * ((16/9) / (9/16)). Used only when the caller cannot supply the real
 * stage/mask geometry; otherwise the fill scale is derived from that
 * geometry so the safe zone matches the actual crop (e.g. ultrawide).
 */
export const PORTRAIT_FOLLOW_SCALE = 256 / 81;

export function resolvePortraitFollowScale(
	stageSize?: { width: number; height: number },
	baseMask?: { width: number; height: number },
): number {
	if (
		stageSize &&
		baseMask &&
		stageSize.width > 0 &&
		stageSize.height > 0 &&
		baseMask.width > 0 &&
		baseMask.height > 0
	) {
		// Same fill scale computeCameraTransform applies to the stage.
		return Math.max(stageSize.width / baseMask.width, stageSize.height / baseMask.height);
	}
	return PORTRAIT_FOLLOW_SCALE;
}

export type PreviewMotionMode = "spring" | "snap" | "preserve";

const connectedCameras = new WeakMap<
	CursorFollowCameraState,
	{
		key: string;
		startFocus: ZoomFocus;
		endCamera: CursorFollowCameraState;
	}
>();

/**
 * Decide how the preview camera should react to the current transport state.
 * A plain pause must preserve the last composed frame; recomputing the projected
 * target there causes the image to jump as soon as the user presses Space.
 */
export function resolvePreviewMotionMode({
	isPlaying,
	isSeeking,
	shouldSnapPausedFrame,
	zoomClassicMode,
}: {
	isPlaying: boolean;
	isSeeking: boolean;
	shouldSnapPausedFrame: boolean;
	zoomClassicMode: boolean;
}): PreviewMotionMode {
	if (isSeeking || shouldSnapPausedFrame || (isPlaying && zoomClassicMode)) {
		return "snap";
	}

	return isPlaying ? "spring" : "preserve";
}

/** Match export's one-composition-per-media-frame behavior. */
export function shouldComposePreviewFrame({
	motionMode,
	isSeeking = false,
	contentTimeChanged,
	shouldSnapPausedFrame,
	hasPendingNeutralFrame = false,
}: {
	motionMode: PreviewMotionMode;
	isSeeking?: boolean;
	contentTimeChanged: boolean;
	shouldSnapPausedFrame: boolean;
	hasPendingNeutralFrame?: boolean;
}): boolean {
	// Do not consume the pending composition against the old decoded image.
	if (isSeeking || (motionMode === "preserve" && !hasPendingNeutralFrame)) {
		return false;
	}

	return contentTimeChanged || shouldSnapPausedFrame;
}

/** Resolve the camera target for a media timestamp, independent of renderer. */
export function resolveSceneZoomTarget({
	zoomRegions,
	timeMs,
	cursorTimeMs = timeMs,
	connectZooms,
	zoomInDurationMs,
	zoomOutDurationMs,
	connectedZoomGapMs,
	connectedZoomDurationMs,
	zoomClassicMode,
	cursorTelemetry,
	cursorFollowCamera,
	sourceCrop,
	portraitMouseFollow,
	stageSize,
	baseMask,
}: {
	zoomRegions: ZoomRegion[];
	timeMs: number;
	cursorTimeMs?: number;
	connectZooms?: boolean;
	zoomInDurationMs?: number;
	zoomOutDurationMs?: number;
	connectedZoomGapMs?: number;
	connectedZoomDurationMs?: number;
	zoomClassicMode?: boolean;
	cursorTelemetry?: CursorTelemetryPoint[];
	cursorFollowCamera: CursorFollowCameraState;
	sourceCrop?: CropRegion;
	/**
	 * Opt-in (default off): in portrait output, keep a full-bleed vertical
	 * crop that smart-follows the cursor instead of the fixed letterbox.
	 * Callers must only enable this for portrait aspect ratios. Zoom regions
	 * are ignored while it is on so the framing stays predictable.
	 */
	portraitMouseFollow?: boolean;
	/** Stage/mask geometry so the portrait safe zone matches the real crop. */
	stageSize?: { width: number; height: number };
	baseMask?: { width: number; height: number };
}): SceneZoomTarget {
	if (portraitMouseFollow) {
		const scale = resolvePortraitFollowScale(stageSize, baseMask);
		// No cursor data: hold a centered full-bleed crop. Zoom regions stay
		// suppressed while the toggle is on, same as with telemetry.
		const focus =
			cursorTelemetry && cursorTelemetry.length > 0
				? computeCursorFollowFocus(
						cursorFollowCamera,
						cursorTelemetry,
						cursorTimeMs,
						scale,
						1,
						DEFAULT_FOCUS,
						{ snapToEdgesRatio: SNAP_TO_EDGES_RATIO_AUTO, sourceCrop },
					)
				: DEFAULT_FOCUS;
		return {
			scale,
			// Vertical position stays centered; only the horizontal crop pans.
			focus: { cx: focus.cx, cy: 0.5 },
			progress: 1,
			automatic: true,
			portraitFollow: true,
		};
	}
	const { region, strength, zoomingOut, blendedScale, transition, completedTransition } =
		findDominantRegion(zoomRegions, timeMs, {
			connectZooms,
			zoomInDurationMs,
			zoomOutDurationMs,
			connectedZoomGapMs,
			connectedZoomDurationMs,
			sourceCrop,
		});

	if (!region || strength <= 0) {
		// A later zoom-in must not inherit the previous zoom-out's frozen focus.
		resetCursorFollowCamera(cursorFollowCamera);
		connectedCameras.delete(cursorFollowCamera);
		return { scale: 1, focus: DEFAULT_FOCUS, progress: 0 };
	}

	const weight = {
		...(isCinematicZoomMotion({ zoomInDurationMs, zoomOutDurationMs })
			? { cinematic: true }
			: {}),
		...(region.mode === "manual" ? {} : { automatic: true }),
	};
	const scale = blendedScale ?? ZOOM_DEPTH_SCALES[region.depth];
	if (transition) {
		let camera = connectedCameras.get(cursorFollowCamera);
		if (camera?.key !== transition.key) {
			if (camera) Object.assign(cursorFollowCamera, camera.endCamera);
			camera = {
				key: transition.key,
				startFocus: cursorFollowCamera.initialized
					? { cx: cursorFollowCamera.focusX, cy: cursorFollowCamera.focusY }
					: transition.startFocus,
				endCamera: createCursorFollowCameraState(),
			};
			connectedCameras.set(cursorFollowCamera, camera);
		}
		const endFocus =
			!zoomClassicMode && region.mode !== "manual" && cursorTelemetry?.length
				? computeCursorFollowFocus(
						camera.endCamera,
						cursorTelemetry,
						cursorTimeMs,
						transition.endScale,
						strength,
						transition.endFocus,
						{ snapToEdgesRatio: SNAP_TO_EDGES_RATIO_AUTO, sourceCrop, zoomingOut },
					)
				: transition.endFocus;
		return {
			...weight,
			scale,
			focus: {
				cx:
					camera.startFocus.cx +
					(endFocus.cx - camera.startFocus.cx) * transition.progress,
				cy:
					camera.startFocus.cy +
					(endFocus.cy - camera.startFocus.cy) * transition.progress,
			},
			progress: strength,
			connected: true,
		};
	}
	const pendingCamera = connectedCameras.get(cursorFollowCamera);
	const connectedCamera =
		pendingCamera?.key === completedTransition?.key ? pendingCamera : undefined;
	if (pendingCamera && !connectedCamera) {
		connectedCameras.delete(cursorFollowCamera);
		resetCursorFollowCamera(cursorFollowCamera);
	}
	if (completedTransition && timeMs < region.startMs) {
		// Hold the spring goal until the incoming block starts; physical settling continues.
		const focus = connectedCamera?.endCamera.initialized
			? { cx: connectedCamera.endCamera.focusX, cy: connectedCamera.endCamera.focusY }
			: region.focus;
		return {
			...weight,
			scale,
			focus,
			progress: strength,
			connected: true,
		};
	}
	if (connectedCamera) {
		Object.assign(cursorFollowCamera, connectedCamera.endCamera);
		connectedCameras.delete(cursorFollowCamera);
	}
	let focus = region.focus;
	if (
		!zoomClassicMode &&
		region.mode !== "manual" &&
		cursorTelemetry &&
		cursorTelemetry.length > 0
	) {
		focus = computeCursorFollowFocus(
			cursorFollowCamera,
			cursorTelemetry,
			cursorTimeMs,
			scale,
			strength,
			region.focus,
			{ snapToEdgesRatio: SNAP_TO_EDGES_RATIO_AUTO, sourceCrop, zoomingOut },
		);
	} else {
		// Manual/classic framing owns the camera until automatic follow resumes.
		resetCursorFollowCamera(cursorFollowCamera);
	}

	return {
		...weight,
		scale,
		focus,
		progress: strength,
		connected: Boolean(completedTransition),
	};
}
