import { computeCameraTransform } from "@/components/video-editor/videoPlayback/cameraTransform";
import {
	type CursorFollowCameraState,
	createCursorFollowCameraState,
} from "@/components/video-editor/videoPlayback/cursorFollowCamera";
import { createCameraSampler } from "@/components/video-editor/videoPlayback/mediaMotion";
import {
	createSpringState,
	type SpringState,
} from "@/components/video-editor/videoPlayback/motionSmoothing";
import { resolveSceneZoomTarget } from "@/components/video-editor/videoPlayback/sceneMotion";
import {
	createMotionBlurState,
	type MotionBlurState,
} from "@/components/video-editor/videoPlayback/zoomTransform";
import type { FrameRenderContext } from "./modernFrameRenderer";
import type { AnimationState } from "./modernFrameTypes";
import { createAnimationState } from "./modernFrameUtils";

/** Owns motion resources for one export renderer. */
export class FrameMotion {
	constructor(
		private readonly context: Pick<FrameRenderContext, "scene" | "geometry" | "config">,
	) {}

	animationState: AnimationState = createAnimationState();

	motionBlurState: MotionBlurState = createMotionBlurState();

	springScale: SpringState = createSpringState(1);

	springX: SpringState = createSpringState(0);

	springY: SpringState = createSpringState(0);

	cursorFollowCamera: CursorFollowCameraState = createCursorFollowCameraState();

	lastContentTimeMs: number | null = null;

	lastCursorTimeMs: number | null = null;

	// Portrait follow runs on the preview's absolute 60 Hz motion clock:
	// one persistent sampler steps the fixed grid and the displayed pose is
	// interpolated, so 24/25/30 fps exports match preview framing and clip
	// cuts never sample cursor telemetry from removed footage.
	private readonly portraitSampler = createCameraSampler();

	updateAnimationState(timeMs: number, cursorTimeMs = timeMs): number {
		if (this.context.config.portraitMouseFollow) {
			return this.updatePortraitAnimationState(timeMs, cursorTimeMs);
		}
		return this.updateAnimationStateOnce(timeMs, cursorTimeMs);
	}

	private updatePortraitAnimationState(timeMs: number, cursorTimeMs: number): number {
		if (!this.context.scene.cameraContainer || !this.context.geometry.layoutCache) {
			return 0;
		}
		const config = this.context.config;
		const { stageSize, maskRect } = this.context.geometry.layoutCache;
		const { target, transform } = this.portraitSampler(
			{
				zoomRegions: config.zoomRegions,
				connectZooms: config.connectZooms,
				zoomInDurationMs: config.zoomInDurationMs,
				zoomOutDurationMs: config.zoomOutDurationMs,
				connectedZoomGapMs: config.connectedZoomGapMs,
				connectedZoomDurationMs: config.connectedZoomDurationMs,
				zoomClassicMode: config.zoomClassicMode,
				portraitMouseFollow: true,
				cursorTelemetry: config.cursorTelemetry,
				sourceCrop: config.cropRegion,
				stageSize,
				baseMask: maskRect,
				zoomSmoothness: config.zoomSmoothness,
				cameraSpringStiffnessMultiplier: config.cameraSpringStiffnessMultiplier,
				cameraSpringDampingMultiplier: config.cameraSpringDampingMultiplier,
				cameraSpringMassMultiplier: config.cameraSpringMassMultiplier,
				// Without timeline effects the frame time already is source
				// time; mapping it through the clips again would double-map.
				clipRegions: config.timelineEffects ? config.clipRegions : undefined,
				cursorTimeMsForTimelineMs: config.timelineEffects
					? config.sampleSourceTimeMs
					: undefined,
			},
			timeMs,
		);
		const state = this.animationState;
		const previousScale = state.appliedScale;
		const previousX = state.x;
		const previousY = state.y;
		state.scale = target.scale;
		state.focusX = target.focus.cx;
		state.focusY = target.focus.cy;
		state.progress = target.progress;
		state.appliedScale = transform.scale;
		state.x = transform.x;
		state.y = transform.y;
		this.lastContentTimeMs = timeMs;
		this.lastCursorTimeMs = cursorTimeMs;
		return Math.max(
			Math.abs(state.appliedScale - previousScale),
			Math.abs(state.x - previousX) / Math.max(1, stageSize.width),
			Math.abs(state.y - previousY) / Math.max(1, stageSize.height),
		);
	}

	private updateAnimationStateOnce(timeMs: number, cursorTimeMs = timeMs): number {
		if (!this.context.scene.cameraContainer || !this.context.geometry.layoutCache) {
			return 0;
		}

		const target = resolveSceneZoomTarget({
			zoomRegions: this.context.config.zoomRegions,
			timeMs,
			cursorTimeMs,
			connectZooms: this.context.config.connectZooms,
			zoomInDurationMs: this.context.config.zoomInDurationMs,
			zoomOutDurationMs: this.context.config.zoomOutDurationMs,
			connectedZoomGapMs: this.context.config.connectedZoomGapMs,
			connectedZoomDurationMs: this.context.config.connectedZoomDurationMs,
			zoomClassicMode: this.context.config.zoomClassicMode,
			portraitMouseFollow: this.context.config.portraitMouseFollow,
			cursorTelemetry: this.context.config.cursorTelemetry,
			cursorFollowCamera: this.cursorFollowCamera,
			sourceCrop: this.context.config.cropRegion,
			stageSize: this.context.geometry.layoutCache.stageSize,
			baseMask: this.context.geometry.layoutCache.maskRect,
		});

		const state = this.animationState;
		const previousScale = state.appliedScale;
		const previousX = state.x;
		const previousY = state.y;

		state.scale = target.scale;
		state.focusX = target.focus.cx;
		state.focusY = target.focus.cy;
		state.progress = target.progress;

		const deltaMs =
			this.lastContentTimeMs !== null ? timeMs - this.lastContentTimeMs : 1000 / 60;
		this.lastContentTimeMs = timeMs;
		this.lastCursorTimeMs = cursorTimeMs;
		const transform = computeCameraTransform({
			target,
			stageSize: this.context.geometry.layoutCache.stageSize,
			baseMask: this.context.geometry.layoutCache.maskRect,
			springScale: this.springScale,
			springX: this.springX,
			springY: this.springY,
			deltaMs,
			// Classic mode snaps zoom regions; portrait follow always eases.
			snap: this.context.config.zoomClassicMode && !this.context.config.portraitMouseFollow,
			zoomSmoothness: this.context.config.zoomSmoothness,
			tuning: {
				stiffnessMultiplier: this.context.config.cameraSpringStiffnessMultiplier,
				dampingMultiplier: this.context.config.cameraSpringDampingMultiplier,
				massMultiplier: this.context.config.cameraSpringMassMultiplier,
			},
		});
		state.appliedScale = transform.scale;
		state.x = transform.x;
		state.y = transform.y;

		return Math.max(
			Math.abs(state.appliedScale - previousScale),
			Math.abs(state.x - previousX) /
				Math.max(1, this.context.geometry.layoutCache.stageSize.width),
			Math.abs(state.y - previousY) /
				Math.max(1, this.context.geometry.layoutCache.stageSize.height),
		);
	}
}
