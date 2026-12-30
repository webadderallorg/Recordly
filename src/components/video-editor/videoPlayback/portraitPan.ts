import {
	type AnnotationRegion,
	type ClipRegion,
	type CropRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
	mapTimelineTimeToSourceTime,
	sortClipRegions,
	type ZoomRegion,
} from "../types";
import {
	computeCursorFollowFocus,
	createCursorFollowCameraState,
	SNAP_TO_EDGES_RATIO_AUTO,
} from "./cursorFollowCamera";
import { createMotionClock, MOTION_STEP_MS } from "./mediaMotion";
import { createSpringState, getZoomSpringConfig, stepSpringValue } from "./motionSmoothing";

export function shouldFollowPortrait(
	ratio: number,
	samples: CursorTelemetryPoint[],
	annotations: AnnotationRegion[],
) {
	// Hand-placed privacy masks are relative to a fixed crop. Never move the
	// underlying recording away from a mask that protects source pixels.
	return (
		ratio > 0 &&
		ratio < 1 &&
		samples.length > 0 &&
		!annotations.some((a) => a.type === "blur" && !a.maskGroup?.scanCrop)
	);
}

// Keep both interpolation endpoints inside the retained source interval.
// A clip can start or end between samples, or contain no samples at all.
function retainedCursorRange(clip: ClipRegion, samples: CursorTelemetryPoint[]) {
	const lowerBound = (timeMs: number) => {
		let low = 0;
		let high = samples.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (samples[mid].timeMs < timeMs) low = mid + 1;
			else high = mid;
		}
		return low;
	};
	const first = lowerBound(getClipSourceStartMs(clip));
	const end = lowerBound(getClipSourceEndMs(clip));
	return first < end ? { first: samples[first].timeMs, last: samples[end - 1].timeMs } : null;
}

type PanOptions = {
	cursorTelemetry?: CursorTelemetryPoint[];
	zoomRegions: ZoomRegion[];
	clipRegions?: ClipRegion[];
	sampleSourceTimeMs?: (timeMs: number) => number;
	zoomSmoothness?: number;
};
export function exportPanOptions(config: PanOptions & { timelineEffects?: boolean }): PanOptions {
	return {
		cursorTelemetry: config.cursorTelemetry,
		zoomRegions: config.zoomRegions,
		zoomSmoothness: config.zoomSmoothness,
		clipRegions: config.timelineEffects ? config.clipRegions : undefined,
		sampleSourceTimeMs: config.timelineEffects ? config.sampleSourceTimeMs : undefined,
	};
}

type PanMask = {
	x: number;
	width: number;
	portraitSource?: CropRegion;
	sourceCrop?: CropRegion;
};

// Tracking only translates the recording underneath its mask. The normal
// camera remains responsible for the entire zoom envelope and focus.
export function createPortraitPan() {
	let keys: unknown[] = [];
	let clock: ReturnType<typeof buildClock> | undefined;
	function buildClock(
		options: PanOptions,
		source: CropRegion,
		span: number,
		samples: CursorTelemetryPoint[],
	) {
		const clips = sortClipRegions(options.clipRegions ?? []);
		const springConfig = getZoomSpringConfig(options.zoomSmoothness);
		const manual = options.zoomRegions.filter((z) => z.mode === "manual");
		return createMotionClock(() => {
			const camera = createCursorFollowCameraState();
			const spring = createSpringState(0.5);
			let lastClip: ClipRegion | null = null;
			let range: ReturnType<typeof retainedCursorRange> = null;
			const step = (t: number) => {
				// A seek can replay thousands of steps. Sort once and reuse the
				// retained interval until the next cut.
				const clip =
					lastClip && lastClip.startMs <= t && t < lastClip.endMs
						? lastClip
						: (clips.find((c) => c.startMs <= t && t < c.endMs) ?? null);
				if (clip !== lastClip) {
					lastClip = clip;
					range = clip ? retainedCursorRange(clip, samples) : null;
				}
				if (clips.length && !range) return spring.value;
				// Hold the underlying picture still while a manual zoom owns the view.
				if (spring.initialized && manual.some((z) => z.startMs <= t && t < z.endMs))
					return spring.value;
				let time = options.sampleSourceTimeMs?.(t) ?? t;
				if (!options.sampleSourceTimeMs && clip)
					time = mapTimelineTimeToSourceTime(t, [clip]);
				if (range) time = Math.max(range.first, Math.min(range.last, time));
				const target = computeCursorFollowFocus(
					camera,
					samples,
					time,
					1 / span,
					1,
					{ cx: 0.5, cy: 0.5 },
					{ sourceCrop: source, snapToEdgesRatio: SNAP_TO_EDGES_RATIO_AUTO },
				);
				return stepSpringValue(spring, target.cx, MOTION_STEP_MS, springConfig);
			};
			return Object.assign(step, {
				snapshot: () => ({ camera: { ...camera }, spring: { ...spring } }),
				restore: (value: unknown) => {
					const state = value as { camera: typeof camera; spring: typeof spring };
					Object.assign(camera, state.camera);
					Object.assign(spring, state.spring);
				},
			});
		});
	}
	return (mask: PanMask, sprite: { x: number }, options: PanOptions, timeMs: number) => {
		const source = mask.portraitSource,
			visible = mask.sourceCrop,
			samples = options.cursorTelemetry;
		if (!source || !visible || !samples?.length) return;
		const span = visible.width / source.width;
		const next = [
			source.x,
			source.y,
			source.width,
			source.height,
			span,
			samples,
			options.clipRegions,
			options.sampleSourceTimeMs,
			options.zoomRegions,
			options.zoomSmoothness,
		];
		if (!clock || next.some((v, i) => v !== keys[i])) {
			clock = buildClock(options, source, span, samples);
			keys = next;
		}
		const { a, b, mix } = clock(timeMs, () => 0);
		const offset = Math.max(0, Math.min(1 - span, a + (b - a) * mix - span / 2));
		const x = source.x + offset * source.width;
		mask.sourceCrop = { ...visible, x };
		sprite.x = mask.x - (x * mask.width) / visible.width;
	};
}
