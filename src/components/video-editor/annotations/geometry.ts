import type { AnnotationRegion } from "../types";
import { annotationRect } from "./scene";

export type AnnotationBounds = Pick<AnnotationRegion, "position" | "size">;
export type Rect = { x: number; y: number; width: number; height: number };
export type SceneTransform = { scale: number; x: number; y: number };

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
		move(dx: number, dy: number) {
			return { x: position.x + dx / unitX, y: position.y + dy / unitY };
		},
		resize(corner: string, delta: { width: number; height: number }): AnnotationBounds {
			const width = Math.max(1, size.width + delta.width / unitX);
			const height = Math.max(1, size.height + delta.height / unitY);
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
