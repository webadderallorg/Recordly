import { DEFAULT_CONNECTED_ZOOM_GAP_MS } from "../types";
import { computeCameraTransform } from "./cameraTransform";
import { createCursorFollowCameraState } from "./cursorFollowCamera";
import { createSpringState } from "./motionSmoothing";
import { resolveSceneZoomTarget } from "./sceneMotion";
import { getConnectedRegionPairs, getConnectedZoomEndMs } from "./zoomRegionUtils";

export const MOTION_STEP_MS = 1000 / 60;

/** Restorable camera checkpoints are kept every 5 s of timeline time. */
const CHECKPOINT_INTERVAL_STEPS = 300;
const REPLAY_THRESHOLD_STEPS = 120;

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
		if ((lower < index && !recent.has(lower)) || upper - index > REPLAY_THRESHOLD_STEPS) {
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
			// Zoom sampling can ask the pan for every intervening grid point
			// after sampling the output time, especially on low-fps exports.
			recent.delete(index - (step.snapshot ? REPLAY_THRESHOLD_STEPS + 2 : 4));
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

type FrameInput = Pick<
	Parameters<typeof resolveSceneZoomTarget>[0],
	"sourceCrop" | "cursorTimeMs" | "cursorTelemetry"
>;
type Options = Omit<
	Parameters<typeof resolveSceneZoomTarget>[0],
	"timeMs" | "cursorTimeMs" | "cursorFollowCamera"
> & {
	stageSize: { width: number; height: number };
	baseMask: { x: number; y: number; width: number; height: number };
	// Portrait motion changes the source viewport over time. Reconstruct it at
	// each simulation step, even when seeking directly into a zoom.
	frameAt?: (timeMs: number) => FrameInput;
	zoomSmoothness?: number;
	cameraSpringStiffnessMultiplier?: number;
	cameraSpringDampingMultiplier?: number;
	cameraSpringMassMultiplier?: number;
};

export function createCameraSampler() {
	let last: unknown[] = [];
	let clock: ReturnType<typeof buildClock> | undefined;
	function buildClock(options: Options) {
		return createMotionClock(() => {
			const cursorFollowCamera = createCursorFollowCameraState();
			const springScale = createSpringState(1),
				springX = createSpringState(0),
				springY = createSpringState(0);
			return (timeMs) => {
				const frame = options.frameAt?.(timeMs);
				const target = resolveSceneZoomTarget({
					...options,
					...frame,
					panning: Boolean(frame),
					timeMs,
					cursorFollowCamera,
				});
				const transform = computeCameraTransform({
					...options,
					target,
					springScale,
					springX,
					springY,
					deltaMs: MOTION_STEP_MS,
					snap: options.zoomClassicMode,
					tuning: {
						stiffnessMultiplier: options.cameraSpringStiffnessMultiplier,
						dampingMultiplier: options.cameraSpringDampingMultiplier,
						massMultiplier: options.cameraSpringMassMultiplier,
					},
				});
				return { target, transform };
			};
		});
	}
	return (options: Options, timeMs: number) => {
		const { stageSize, baseMask, sourceCrop, zoomRegions } = options;
		const keys = [
			options.frameAt,
			zoomRegions,
			options.cursorTelemetry,
			options.connectZooms,
			options.zoomInDurationMs,
			options.zoomOutDurationMs,
			options.connectedZoomGapMs,
			options.connectedZoomDurationMs,
			options.zoomClassicMode,
			options.zoomSmoothness,
			options.cameraSpringStiffnessMultiplier,
			options.cameraSpringDampingMultiplier,
			options.cameraSpringMassMultiplier,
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
