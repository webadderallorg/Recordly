import { Container } from "pixi.js";
import type { Camera3DPreset, ZoomRegion3D } from "../types";

export type { Camera3DPreset };

/**
 * Tilt is an affine approximation of depth. Opposite edges stay parallel.
 * A shared Pixi parent keeps the preview and both exporters aligned without
 * an extra render pass or changes to masks and filters. The child camera's
 * scale and position are overwritten by applyZoomTransform on each frame.
 */
export interface Camera3DState {
	/** Signed tilt about the Y axis, in degrees. Positive turns the right edge away. */
	rotateY: number;
	/** Signed tilt about the X axis, in degrees. Positive drops the top edge away. */
	rotateX: number;
	/** Independent forward motion, including during a blend between two tilts. */
	dolly: number;
	perspective: number;
}

export const ZERO_CAMERA_3D_STATE: Camera3DState = {
	rotateY: 0,
	rotateX: 0,
	perspective: 0,
	dolly: 0,
};

/**
 * Preset tilts. Kept small on purpose: past roughly 12 degrees a screen
 * recording reads as a gimmick rather than depth, and beyond ~20 degrees the
 * far edge of a UI becomes unreadable.
 */
export const CAMERA_3D_PRESETS: Record<Exclude<Camera3DPreset, "none">, Camera3DState> = {
	"tilt-left": { rotateY: -8, rotateX: 0, perspective: 0.42, dolly: 0 },
	"tilt-right": { rotateY: 8, rotateX: 0, perspective: 0.42, dolly: 0 },
	"tilt-up": { rotateY: 0, rotateX: -7, perspective: 0.38, dolly: 0 },
	"tilt-down": { rotateY: 0, rotateX: 7, perspective: 0.38, dolly: 0 },
	dolly: { rotateY: 0, rotateX: 0, perspective: 0.55, dolly: 0.55 },
};

export function resolveCamera3DState(preset: Camera3DPreset): Camera3DState {
	if (preset === "none") {
		return ZERO_CAMERA_3D_STATE;
	}
	return CAMERA_3D_PRESETS[preset];
}

/**
 * Resolve a region's 3D move, scaled by its intensity.
 *
 * Returns the zero state for an absent move, for preset "none", and for
 * intensity 0 — so every pre-existing region takes the identity path and its
 * output is bit-identical to before this feature.
 */
export function resolveRegion3DState(move?: ZoomRegion3D | null): Camera3DState {
	if (!move || move.preset === "none") {
		return ZERO_CAMERA_3D_STATE;
	}

	const intensity = clamp(move.intensity ?? 1, 0, 1);
	if (intensity === 0) {
		return ZERO_CAMERA_3D_STATE;
	}

	const base = resolveCamera3DState(move.preset);
	return {
		rotateY: base.rotateY * intensity,
		rotateX: base.rotateX * intensity,
		dolly: base.dolly * intensity,
		perspective: base.perspective * intensity,
	};
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

/** Convert the preset angles and intensity to Pixi skew angles and uniform scale. */
export function computeCamera3DTransform(
	state: Camera3DState,
	stageSize: { width: number; height: number },
): { skewX: number; skewY: number; scale: number } {
	if (
		stageSize.width <= 0 ||
		stageSize.height <= 0 ||
		(state.rotateX === 0 && state.rotateY === 0 && state.perspective === 0 && state.dolly === 0)
	) {
		return { skewX: 0, skewY: 0, scale: 1 };
	}

	const perspective = clamp(state.perspective, 0, 1);
	const skewX = clamp((state.rotateY / 90) * perspective, -1, 1);
	const skewY = clamp((state.rotateX / 90) * perspective, -1, 1);

	// Pixi skew uses radians. The visual gain gives the full horizontal
	// preset a visible slant of roughly 0.19 radians.
	const skewScale = 5;
	const skewXOut = clamp(skewX * skewScale, -1, 1);
	const skewYOut = clamp(skewY * skewScale, -1, 1);

	// Compensate for some of the exposed background along the tilted edges.
	const shrink = Math.abs(skewXOut) + Math.abs(skewYOut);
	// A pure dolly moves the frame forward without shearing it.
	const scale = 1 + shrink * 0.35 + clamp(state.dolly, 0, 1) * 0.12;

	return { skewX: skewXOut, skewY: skewYOut, scale };
}

/**
 * Apply a 3D state to the tilt container.
 *
 * `pivot` is set to the stage centre because the content is already centred by
 * `computeZoomTransform`; anchoring the tilt anywhere else would swing the
 * frame off-screen instead of rotating it in place.
 */
export function applyCamera3DTransform(
	tiltContainer: Container,
	state: Camera3DState,
	stageSize: { width: number; height: number },
) {
	tiltContainer.pivot.set(stageSize.width / 2, stageSize.height / 2);
	tiltContainer.position.set(stageSize.width / 2, stageSize.height / 2);

	const { skewX, skewY, scale } = computeCamera3DTransform(state, stageSize);

	if (skewX === 0 && skewY === 0 && scale === 1) {
		// Reset rather than leave a stale transform on the container, so a
		// region without a 3D move is provably identical to today's output.
		tiltContainer.skew.x = 0;
		tiltContainer.skew.y = 0;
		tiltContainer.scale.set(1);
		return;
	}

	tiltContainer.skew.x = skewX;
	tiltContainer.skew.y = skewY;
	tiltContainer.scale.set(scale);
}

export function createCamera3DContainer(): Container {
	const container = new Container();
	container.sortableChildren = false;
	return container;
}

export function mountCamera3D(stage: Container, camera: Container) {
	const tilt = createCamera3DContainer();
	tilt.addChild(camera);
	stage.addChild(tilt);
}

export function cameraStateAtProgress(target: {
	progress: number;
	move3d?: Camera3DState;
}): Camera3DState {
	const state = target.move3d ?? ZERO_CAMERA_3D_STATE;
	return {
		rotateX: state.rotateX * target.progress,
		rotateY: state.rotateY * target.progress,
		perspective: state.perspective,
		dolly: state.dolly * target.progress,
	};
}

export function applyCameraMove(
	camera: Container | null,
	target: { progress: number; move3d?: Camera3DState },
	size: { width: number; height: number },
) {
	if (!camera?.parent) return;
	applyCamera3DTransform(camera.parent, cameraStateAtProgress(target), size);
}

/** Snapshot the camera parent's stage-space transform for DOM and canvas overlays.
 * Pixi updates this lazily, after the preview publishes its annotation frame.
 */
export function cameraTiltMatrix(
	camera: Container | null,
	size?: { width: number; height: number },
) {
	const tilt = camera?.parent;
	if (!tilt || (!tilt.skew.x && !tilt.skew.y && tilt.scale.x === 1 && tilt.scale.y === 1))
		return undefined;
	if (size) {
		tilt.pivot.set(size.width / 2, size.height / 2);
		tilt.position.set(size.width / 2, size.height / 2);
	}
	tilt.updateLocalTransform();
	const { a, b, c, d, tx, ty } = tilt.localTransform;
	return [a, b, c, d, tx, ty] as const;
}
