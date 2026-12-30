import type { AnnotationRegion } from "../types";
import { annotationRect } from "./scene";

export type AnnotationBounds = Pick<AnnotationRegion, "position" | "size">;
export type Rect = { x: number; y: number; width: number; height: number };
export type SceneTransform = { scale: number; x: number; y: number };

// Shortcuts are screen overlays. Shrink around their authored center as the
// camera zooms, with a readability floor for deep zooms.
export function shortcutScale(zoom: number) {
	return Math.max(0.65, 1 / Math.sqrt(Math.max(1, zoom)));
}
export function shortcutFrame(rect: Rect, zoom: number) {
	const scale = shortcutScale(zoom);
	return {
		x: rect.x + (rect.width * (1 - scale)) / 2,
		y: rect.y + (rect.height * (1 - scale)) / 2,
		width: rect.width * scale,
		height: rect.height * scale,
	};
}

// Freeze this projection at pointer-down. Camera and motion updates during a
// gesture must never become part of the authored coordinates.
export function annotationGeometry(
	region: AnnotationBounds & Partial<Pick<AnnotationRegion, "type">>,
	recording: Rect,
	camera: SceneTransform,
	pose = region.position,
) {
	const shortcut = region.type === "shortcut";
	const zoom = Number.isFinite(camera.scale) && camera.scale > 0 ? camera.scale : 1;
	const scale = shortcut ? 1 : zoom;
	const resizeScale = shortcut ? shortcutScale(zoom) : 1;
	const unitX = (recording.width * scale) / 100;
	const unitY = (recording.height * scale) / 100;
	const scene = annotationRect(region, recording, pose);
	const { position, size } = region;
	return {
		frame: shortcut
			? shortcutFrame(scene, zoom)
			: {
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
			const width = Math.max(1, size.width + delta.width / (unitX * resizeScale));
			const height = Math.max(1, size.height + delta.height / (unitY * resizeScale));
			return {
				position: {
					x:
						position.x +
						((size.width - width) *
							(1 + (corner.endsWith("Left") ? resizeScale : -resizeScale))) /
							2,
					y:
						position.y +
						((size.height - height) *
							(1 + (corner.startsWith("top") ? resizeScale : -resizeScale))) /
							2,
				},
				size: { width, height },
			};
		},
	};
}
