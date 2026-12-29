import {
	type ClipRegion,
	type CursorTelemetryPoint,
	DEFAULT_CONNECTED_ZOOM_GAP_MS,
	findClipAtTimelineTime,
	getClipSourceEndMs,
	getClipSourceStartMs,
	mapTimelineTimeToSourceTime,
} from "../types";
import { computeCameraTransform } from "./cameraTransform";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { createSpringState } from "./motionSmoothing";
import { resolveSceneZoomTarget, type SceneZoomTarget } from "./sceneMotion";
import { getConnectedRegionPairs, getConnectedZoomEndMs } from "./zoomRegionUtils";

export const MOTION_STEP_MS = 1000 / 60;

/** Restorable camera checkpoints are kept every 5 s of timeline time. */
const CHECKPOINT_INTERVAL_STEPS = 300;

type MotionStep<T> = ((timeMs: number) => T) & {
	/** Capture the step's internal state so a seek can restore it. */
	snapshot?: () => unknown;
	restore?: (snapshot: unknown) => void;
};

// Follow decisions have memory. Never let a skipped display tick or the encoder
// frame rate decide which cursor positions crossed the safe zone.
export function createMotionClock<T>(createStep: () => MotionStep<T>) {
	let step = createStep();
	let index = -1;
	const recent = new Map<number, T>();
	// Checkpoints let a backward seek replay from the nearest preceding
	// snapshot instead of synchronously re-stepping the whole prefix
	// (which stalls scrubbing on long recordings).
	const checkpoints = new Map<number, { state: unknown; value: T }>();
	return (timeMs: number, start: (timeMs: number) => number) => {
		const position = Number.isFinite(timeMs) ? Math.max(0, timeMs) / MOTION_STEP_MS : 0;
		const upper = Math.ceil(position - 1e-7);
		const lower = Math.max(0, upper - 1);
		if ((lower < index && !recent.has(lower)) || upper - index > 120) {
			const first = Math.max(0, Math.floor(start(timeMs) / MOTION_STEP_MS) - 2);
			if (lower < index || first > index + 1) {
				// Restore the nearest checkpoint at or before the destination
				// (never before the intended replay start, so a fresh-start
				// replay keeps its exact semantics), then step forward.
				let checkpointIndex = -1;
				if (step.restore) {
					for (const candidate of checkpoints.keys()) {
						if (
							candidate <= lower &&
							candidate >= first - 1 &&
							candidate > checkpointIndex
						) {
							checkpointIndex = candidate;
						}
					}
				}
				if (checkpointIndex >= 0) {
					const checkpoint = checkpoints.get(checkpointIndex)!;
					step.restore!(checkpoint.state);
					index = checkpointIndex;
					recent.clear();
					recent.set(index, checkpoint.value);
				} else {
					step = createStep();
					index = first - 1;
					recent.clear();
					checkpoints.clear();
				}
			}
		}
		while (index < upper) {
			++index;
			const value = step(index * MOTION_STEP_MS);
			recent.set(index, value);
			recent.delete(index - 4);
			if (step.snapshot && index % CHECKPOINT_INTERVAL_STEPS === 0) {
				checkpoints.set(index, { state: step.snapshot(), value });
			}
		}
		return {
			lowerMs: lower * MOTION_STEP_MS,
			upperMs: upper * MOTION_STEP_MS,
			a: recent.get(lower)!,
			b: recent.get(upper)!,
			mix: upper - position < 1e-7 ? 1 : position - lower,
		};
	};
}

type Options = Omit<
	Parameters<typeof resolveSceneZoomTarget>[0],
	"timeMs" | "cursorTimeMs" | "cursorFollowCamera"
> & {
	stageSize: { width: number; height: number };
	baseMask: { x: number; y: number; width: number; height: number };
	zoomSmoothness?: number;
	cameraSpringStiffnessMultiplier?: number;
	cameraSpringDampingMultiplier?: number;
	cameraSpringMassMultiplier?: number;
	/**
	 * Edited timeline: grid steps are timeline times; the cursor is read at
	 * the mapped source time, so removed footage never steers the camera
	 * and speed changes keep the same history in preview and export. Steps
	 * falling in a gap between clips preserve the previous portrait target
	 * instead of reading boundary telemetry from removed footage.
	 */
	clipRegions?: ClipRegion[];
	/** Explicit timeline→source mapping (random-access previews). */
	cursorTimeMsForTimelineMs?: (timelineMs: number) => number;
};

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

export function createCameraSampler() {
	let last: unknown[] = [];
	let clock: ReturnType<typeof buildClock> | undefined;
	function buildClock(options: Options) {
		return createMotionClock(() => {
			const cursorFollowCamera = createCursorFollowCameraState();
			const springScale = createSpringState(1),
				springX = createSpringState(0),
				springY = createSpringState(0);
			const followClips =
				options.portraitMouseFollow && options.clipRegions?.length
					? options.clipRegions
					: undefined;
			let lastTarget: SceneZoomTarget | undefined;
			let previousClip: ClipRegion | null = null;
			let retained: ReturnType<typeof retainedCursorRange> = null;
			const step = (timeMs: number) => {
				const activeClip = followClips ? findClipAtTimelineTime(timeMs, followClips) : null;
				if (activeClip !== previousClip) {
					previousClip = activeClip;
					retained =
						activeClip && options.cursorTelemetry
							? retainedCursorRange(activeClip, options.cursorTelemetry)
							: null;
				}
				let target: SceneZoomTarget;
				// Hold the last target across gaps and clips with no retained samples.
				// Before the first such target, use the centered full-bleed crop.
				if (followClips && !retained) {
					target =
						lastTarget ??
						resolveSceneZoomTarget({
							...options,
							timeMs,
							cursorTimeMs: timeMs,
							cursorTelemetry: undefined,
							cursorFollowCamera,
						});
				} else {
					let cursorTimeMs = options.cursorTimeMsForTimelineMs
						? options.cursorTimeMsForTimelineMs(timeMs)
						: options.clipRegions && options.clipRegions.length > 0
							? mapTimelineTimeToSourceTime(timeMs, options.clipRegions)
							: timeMs;
					if (retained) {
						cursorTimeMs = Math.max(
							retained.first,
							Math.min(cursorTimeMs, retained.last),
						);
					}
					target = resolveSceneZoomTarget({
						...options,
						timeMs,
						cursorTimeMs,
						cursorFollowCamera,
					});
				}
				lastTarget = target;
				const transform = computeCameraTransform({
					...options,
					target,
					springScale,
					springX,
					springY,
					deltaMs: MOTION_STEP_MS,
					// Classic mode snaps zoom regions; portrait follow always eases.
					snap: options.zoomClassicMode && !options.portraitMouseFollow,
					tuning: {
						stiffnessMultiplier: options.cameraSpringStiffnessMultiplier,
						dampingMultiplier: options.cameraSpringDampingMultiplier,
						massMultiplier: options.cameraSpringMassMultiplier,
					},
				});
				return { target, transform };
			};
			// Portrait follow replays the whole timeline after a seek;
			// checkpoints keep that history-correct without the O(prefix)
			// stall. Other modes keep their existing fresh-start replay
			// (connected-zoom state lives outside this snapshot).
			if (!options.portraitMouseFollow) return step;
			return Object.assign(step, {
				snapshot: () => ({
					camera: {
						...cursorFollowCamera,
						sourceCrop: cursorFollowCamera.sourceCrop
							? { ...cursorFollowCamera.sourceCrop }
							: undefined,
					},
					springScale: { ...springScale },
					springX: { ...springX },
					springY: { ...springY },
					lastTarget: lastTarget
						? { ...lastTarget, focus: { ...lastTarget.focus } }
						: undefined,
				}),
				restore: (snapshot: unknown) => {
					const state = snapshot as ReturnType<
						NonNullable<MotionStep<unknown>["snapshot"]>
					> & {
						camera: typeof cursorFollowCamera;
						springScale: typeof springScale;
						springX: typeof springX;
						springY: typeof springY;
						lastTarget: SceneZoomTarget | undefined;
					};
					Object.assign(cursorFollowCamera, state.camera, {
						sourceCrop: state.camera.sourceCrop
							? { ...state.camera.sourceCrop }
							: undefined,
					});
					Object.assign(springScale, state.springScale);
					Object.assign(springX, state.springX);
					Object.assign(springY, state.springY);
					lastTarget = state.lastTarget
						? { ...state.lastTarget, focus: { ...state.lastTarget.focus } }
						: undefined;
				},
			});
		});
	}
	return (options: Options, timeMs: number) => {
		const { stageSize, baseMask, sourceCrop, zoomRegions } = options;
		const keys = [
			zoomRegions,
			options.cursorTelemetry,
			options.connectZooms,
			options.zoomInDurationMs,
			options.zoomOutDurationMs,
			options.connectedZoomGapMs,
			options.connectedZoomDurationMs,
			options.zoomClassicMode,
			options.portraitMouseFollow,
			options.zoomSmoothness,
			options.cameraSpringStiffnessMultiplier,
			options.cameraSpringDampingMultiplier,
			options.cameraSpringMassMultiplier,
			options.clipRegions,
			options.cursorTimeMsForTimelineMs,
			stageSize.width,
			stageSize.height,
			baseMask.x,
			baseMask.y,
			baseMask.width,
			baseMask.height,
			sourceCrop?.x,
			sourceCrop?.y,
			sourceCrop?.width,
			sourceCrop?.height,
		];
		if (!clock || keys.some((k, i) => k !== last[i])) {
			last = keys;
			clock = buildClock(options);
		}
		const start = (t: number) => {
			// Portrait follow has camera memory for the whole timeline (the
			// safe-zone focus depends on where the cursor has been), so a seek
			// must replay from the start to match continuous playback/export.
			if (options.portraitMouseFollow) return 0;
			// Replay only the current chain of connected zooms after a seek.
			let from = t;
			if (options.connectZooms) {
				// Short destinations can keep their frozen focus past the block's end.
				for (const { nextRegion } of getConnectedRegionPairs(zoomRegions, options)) {
					if (nextRegion.startMs <= t && t <= getConnectedZoomEndMs(nextRegion, options))
						from = Math.min(from, nextRegion.startMs);
				}
			}
			for (const region of [...zoomRegions].sort((a, b) => b.startMs - a.startMs)) {
				if (region.startMs <= from && region.endMs + DEFAULT_CONNECTED_ZOOM_GAP_MS >= from)
					from = region.startMs;
			}
			return from;
		};
		const sample = (t: number) => {
			const { a, b, mix } = clock!(t, start);
			if (mix === 1) return b;
			const transform = {
				x: a.transform.x + (b.transform.x - a.transform.x) * mix,
				y: a.transform.y + (b.transform.y - a.transform.y) * mix,
				scale: a.transform.scale + (b.transform.scale - a.transform.scale) * mix,
			};
			return { target: b.target, transform };
		};
		const previousTransform = sample(Math.max(0, timeMs - MOTION_STEP_MS)).transform;
		return { ...sample(timeMs), previousTransform };
	};
}
