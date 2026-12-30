import { isCinematicZoomMotion } from "../cursorMotionPresets";
import type { CropRegion, CursorTelemetryPoint, ZoomFocus, ZoomRegion } from "../types";
import { ZOOM_DEPTH_SCALES } from "../types";
import { type Camera3DState, resolveRegion3DState, ZERO_CAMERA_3D_STATE } from "./camera3d";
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
	/**
	 * The dominant region's 3D move, already resolved. Present on every target
	 * so all three renderers (preview and both exporters) read the 3D state
	 * from this one shared resolver rather than re-deriving it from the region
	 * list — that is what keeps preview and export in agreement.
	 */
	move3d?: Camera3DState;
};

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
	zoom3DEnabled = true,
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
	 * Global 2D/3D switch. When false the 3D move is resolved out entirely, so
	 * every region plays as a plain 2D zoom regardless of its own `move3d`.
	 * Defaults to true so 3D is opt-out and existing 3D projects keep working.
	 */
	zoom3DEnabled?: boolean;
}): SceneZoomTarget & { move3d: Camera3DState } {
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
		return { scale: 1, focus: DEFAULT_FOCUS, progress: 0, move3d: ZERO_CAMERA_3D_STATE };
	}

	let move3d = zoom3DEnabled ? resolveRegion3DState(region.move3d) : ZERO_CAMERA_3D_STATE;
	if (transition && zoom3DEnabled) {
		const start = resolveRegion3DState(transition.startMove);
		const blend = (from: number, to: number) => from + (to - from) * transition.progress;
		move3d = {
			rotateX: blend(start.rotateX, move3d.rotateX),
			rotateY: blend(start.rotateY, move3d.rotateY),
			dolly: blend(start.dolly, move3d.dolly),
			perspective: blend(start.perspective, move3d.perspective),
		};
	}
	const weight = {
		move3d,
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
