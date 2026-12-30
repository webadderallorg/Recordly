import { isCinematicZoomMotion } from "../cursorMotionPresets";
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

export type PortraitPanOptions = {
	cursorTelemetry?: CursorTelemetryPoint[];
	zoomRegions: ZoomRegion[];
	clipRegions?: ClipRegion[];
	sampleSourceTimeMs?: (timeMs: number) => number;
	zoomSmoothness?: number;
	zoomInDurationMs?: number;
	zoomOutDurationMs?: number;
	cameraSpringStiffnessMultiplier?: number;
	cameraSpringDampingMultiplier?: number;
	cameraSpringMassMultiplier?: number;
};
export type PortraitPanMask = {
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
		options: PortraitPanOptions,
		source: CropRegion,
		width: number,
		samples: CursorTelemetryPoint[],
	) {
		const span = width / source.width;
		const clips = sortClipRegions(options.clipRegions ?? []);
		const springConfig = getZoomSpringConfig(
			options.zoomSmoothness,
			{
				stiffnessMultiplier: options.cameraSpringStiffnessMultiplier,
				dampingMultiplier: options.cameraSpringDampingMultiplier,
				massMultiplier: options.cameraSpringMassMultiplier,
			},
			isCinematicZoomMotion(options),
		);
		const manual = options.zoomRegions.filter((z) => z.mode === "manual");
		const track = createMotionClock(() => {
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
				if (clips.length && !range) return { center: spring.value, time: undefined };
				let time = options.sampleSourceTimeMs?.(t) ?? t;
				if (!options.sampleSourceTimeMs && clip)
					time = mapTimelineTimeToSourceTime(t, [clip]);
				if (range) time = Math.max(range.first, Math.min(range.last, time));
				// A manual edit owns its framing. Hold the crop still and
				// drop stale momentum before handing control back to the cursor.
				if (spring.initialized && manual.some((z) => z.startMs <= t && t < z.endMs)) {
					spring.velocity = 0;
					return { center: spring.value, time };
				}
				const target = computeCursorFollowFocus(
					camera,
					samples,
					time,
					1 / span,
					1,
					{ cx: 0.5, cy: 0.5 },
					{ sourceCrop: source, snapToEdgesRatio: SNAP_TO_EDGES_RATIO_AUTO },
				);
				return {
					center: stepSpringValue(spring, target.cx, MOTION_STEP_MS, springConfig),
					time,
				};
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
		return (t: number) => {
			const { a, b, mix } = track(t, () => 0);
			const center = a.center + (b.center - a.center) * mix;
			const offset = Math.max(0, Math.min(1 - span, center - span / 2));
			return {
				sourceCrop: {
					...source,
					x: source.x + offset * source.width,
					width,
				},
				cursorTimeMs: b.time,
				cursorTelemetry: b.time === undefined ? undefined : samples,
			};
		};
	}
	return (
		mask: PortraitPanMask,
		sprite: { x: number },
		options: PortraitPanOptions,
		timeMs: number,
	) => {
		const source = mask.portraitSource,
			visible = mask.sourceCrop,
			samples = options.cursorTelemetry;
		if (!source || !visible || !samples?.length) return;

		const next = [
			source.x,
			source.y,
			source.width,
			source.height,
			visible.width,
			samples,
			options.clipRegions,
			options.sampleSourceTimeMs,
			options.zoomRegions,
			options.zoomSmoothness,
			options.zoomInDurationMs,
			options.zoomOutDurationMs,
			options.cameraSpringStiffnessMultiplier,
			options.cameraSpringDampingMultiplier,
			options.cameraSpringMassMultiplier,
		];
		if (!clock || next.some((v, i) => v !== keys[i])) {
			clock = buildClock(options, source, visible.width, samples);
			keys = next;
		}
		mask.sourceCrop = clock(timeMs).sourceCrop;
		sprite.x = mask.x - (mask.sourceCrop.x * mask.width) / visible.width;
		return clock;
	};
}
