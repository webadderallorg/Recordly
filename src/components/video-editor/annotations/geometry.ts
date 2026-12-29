import type { AnnotationRegion } from "../types";
import { annotationRect } from "./scene";

export type AnnotationBounds = Pick<AnnotationRegion, "position" | "size">;
export type Rect = { x: number; y: number; width: number; height: number };
export type SceneTransform = {
	scale: number;
	x: number;
	y: number;
	tilt?: readonly [number, number, number, number, number, number];
};

/** Convert screen movement to camera space. Translation cancels for deltas. */
function untilt(dx: number, dy: number, tilt: SceneTransform["tilt"]) {
	if (!tilt) return { dx, dy };
	const [a, b, c, d] = tilt;
	const det = a * d - b * c;
	return { dx: (d * dx - c * dy) / det, dy: (a * dy - b * dx) / det };
}

// Freeze this projection at pointer-down. Camera and motion updates during a
// gesture must never become part of the authored coordinates.
export function annotationGeometry(
	region: AnnotationBounds,
	recording: Rect,
	camera: SceneTransform,
	pose = region.position,
) {
	const scale = Number.isFinite(camera.scale) && camera.scale > 0 ? camera.scale : 1;
	const unitX = (recording.width * scale) / 100;
	const unitY = (recording.height * scale) / 100;
	const scene = annotationRect(region, recording, pose);
	const { position, size } = region;
	return {
		frame: {
			x: scene.x * scale + camera.x,
			y: scene.y * scale + camera.y,
			width: scene.width * scale,
			height: scene.height * scale,
		},
		unitX,
		unitY,
		move(screenX: number, screenY: number) {
			const { dx, dy } = untilt(screenX, screenY, camera.tilt);
			return { x: position.x + dx / unitX, y: position.y + dy / unitY };
		},
		resize(corner: string, delta: { width: number; height: number }): AnnotationBounds {
			const signX = corner.endsWith("Left") ? -1 : 1;
			const signY = corner.startsWith("top") ? -1 : 1;
			const { dx, dy } = untilt(delta.width * signX, delta.height * signY, camera.tilt);
			const width = Math.max(1, size.width + (signX * dx) / unitX);
			const height = Math.max(1, size.height + (signY * dy) / unitY);
			return {
				position: {
					x: position.x + (corner.endsWith("Left") ? size.width - width : 0),
					y: position.y + (corner.startsWith("top") ? size.height - height : 0),
				},
				size: { width, height },
			};
		},
	};
}
