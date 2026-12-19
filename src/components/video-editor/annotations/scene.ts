import { resolveAnnotationMotion } from "../annotationMotion";
import type { AnnotationRegion, ClipRegion, CropRegion, CursorTelemetryPoint } from "../types";
import { maskAtTime, maskElapsed } from "./tracking";

export interface SceneTime {
	timeMs: number;
	cursorTimeMs?: number;
	telemetry?: CursorTelemetryPoint[];
	crop?: CropRegion;
	clips?: ClipRegion[];
}

// Keep end frames inclusive, especially when adjacent cuts share a privacy mask.
export function isAnnotationActiveAtTime(
	annotation: Pick<AnnotationRegion, "startMs" | "endMs">,
	timeMs: number,
): boolean {
	return (
		Number.isFinite(annotation.startMs) &&
		Number.isFinite(annotation.endMs) &&
		timeMs >= annotation.startMs &&
		timeMs <= annotation.endMs
	);
}

export function byLayer(a: AnnotationRegion, b: AnnotationRegion) {
	return a.zIndex - b.zIndex;
}

export function activeMask(annotation: AnnotationRegion, timeMs: number) {
	if (annotation.type !== "blur" || !isAnnotationActiveAtTime(annotation, timeMs)) return false;
	const group = annotation.maskGroup;
	if (!group) return true;
	const elapsed = maskElapsed(group, annotation.startMs, timeMs);
	return group.areas.some((area) => isAnnotationActiveAtTime(area, elapsed));
}

type Layer = {
	base: AnnotationRegion;
	annotation: AnnotationRegion;
	pose?: ReturnType<typeof annotationPose>;
	areaIndex?: number;
};

function maskLayers(region: AnnotationRegion, timeMs: number, crop?: CropRegion): Layer[] {
	const group = region.maskGroup;
	if (!group) return [{ base: region, annotation: maskAtTime(region, timeMs) }];
	const elapsed = maskElapsed(group, region.startMs, timeMs);
	return group.areas.flatMap((area, areaIndex) => {
		if (!isAnnotationActiveAtTime(area, elapsed)) return [];
		const base = { ...region, ...area };
		const sampled = maskAtTime(base, elapsed);
		if (!crop || !group.scanCrop) return [{ base, annotation: sampled, areaIndex }];
		const bounds = reprojectBounds(sampled, group.scanCrop, crop);
		const { x, y } = bounds.position;
		if (x >= 100 || y >= 100 || x + bounds.size.width <= 0 || y + bounds.size.height <= 0)
			return [];
		return [{ base, annotation: { ...sampled, ...bounds }, areaIndex }];
	});
}

export function activeMasks(regions: readonly AnnotationRegion[], timeMs: number) {
	return regions
		.filter((region) => region.type === "blur" && isAnnotationActiveAtTime(region, timeMs))
		.sort(byLayer)
		.flatMap((region) => maskLayers(region, timeMs).map(({ annotation }) => annotation));
}

export function annotationPose(region: AnnotationRegion, frame: SceneTime) {
	// Masks stay pinned to source pixels even if old project data includes motion.
	if (!region.motion || region.type === "blur") return;
	return resolveAnnotationMotion(
		region,
		frame.timeMs,
		frame.telemetry,
		frame.cursorTimeMs,
		frame.crop,
		frame.clips,
	);
}

export function evaluateScene(regions: readonly AnnotationRegion[], frame: SceneTime) {
	return regions
		.filter((region) => isAnnotationActiveAtTime(region, frame.timeMs))
		.sort(byLayer)
		.flatMap((base): Layer[] =>
			base.type === "blur"
				? maskLayers(base, frame.timeMs, frame.crop)
				: [{ base, annotation: base, pose: annotationPose(base, frame) }],
		);
}

type Bounds = Pick<AnnotationRegion, "position" | "size">;

function reprojectBounds(bounds: Bounds, from: CropRegion, to: CropRegion): Bounds {
	const source = annotationRect(bounds, from);
	return {
		position: {
			x: ((source.x - to.x) / to.width) * 100,
			y: ((source.y - to.y) / to.height) * 100,
		},
		size: { width: (source.width / to.width) * 100, height: (source.height / to.height) * 100 },
	};
}

// Gesture coordinates already contain this frame's tracking offsets and scale.
// Undo them before persisting, otherwise the next frame applies the track twice.
export function authoredBounds(
	base: Bounds & Pick<AnnotationRegion, "maskGroup">,
	sampled: Bounds,
	edit: Bounds,
	crop?: CropRegion,
): Bounds {
	if (base === sampled) return edit;
	const scanCrop = base.maskGroup?.scanCrop;
	if (crop && scanCrop) {
		sampled = reprojectBounds(sampled, crop, scanCrop);
		edit = reprojectBounds(edit, crop, scanCrop);
	}
	return {
		position: {
			x: base.position.x + (edit.position.x - sampled.position.x),
			y: base.position.y + (edit.position.y - sampled.position.y),
		},
		size: {
			width: base.size.width * (edit.size.width / sampled.size.width),
			height: base.size.height * (edit.size.height / sampled.size.height),
		},
	};
}

export function annotationRect(
	region: Pick<AnnotationRegion, "position" | "size">,
	bounds: CropRegion,
	position = region.position,
) {
	return {
		x: bounds.x + (position.x / 100) * bounds.width,
		y: bounds.y + (position.y / 100) * bounds.height,
		width: (region.size.width / 100) * bounds.width,
		height: (region.size.height / 100) * bounds.height,
	};
}
