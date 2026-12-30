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
	const sample = (timeMs: number, start: (timeMs: number) => number) => {
		const position = Number.isFinite(timeMs) ? Math.max(0, timeMs) / MOTION_STEP_MS : 0;
		const upper = Math.ceil(position - 1e-7);
		const lower = Math.max(0, upper - 1);
		if ((lower < index && !recent.has(lower)) || upper - index > REPLAY_THRESHOLD_STEPS) {
			const first = Math.max(0, Math.floor(start(timeMs) / MOTION_STEP_MS) - 2);
			// Checkpoints lie on a fixed grid. A lookup also handles a forward
			// seek back into an interval already replayed by the preview.
			const candidate =
				Math.floor(lower / CHECKPOINT_INTERVAL_STEPS) * CHECKPOINT_INTERVAL_STEPS;
			const checkpoint = checkpoints.get(candidate);
			if (
				step.restore &&
				checkpoint &&
				candidate >= first - 1 &&
				(lower < index || candidate > index)
			) {
				step.restore(checkpoint.state);
				index = candidate;
				recent.clear();
				recent.set(index, checkpoint.value);
			} else if (lower < index || first > index + 1) {
				step = createStep();
				index = first - 1;
				recent.clear();
				checkpoints.clear();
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

	// A cold preview seek must yield between replay batches. Keep the exact
	// spring state and let the next render ask for the latest playhead position.
	function prepare(timeMs: number, start: (timeMs: number) => number) {
		if (!Number.isFinite(timeMs)) return true;
		const deadline = performance.now() + 3;
		const target = Math.ceil(timeMs / MOTION_STEP_MS - 1e-7);
		const candidate =
			Math.floor((target - 1) / CHECKPOINT_INTERVAL_STEPS) * CHECKPOINT_INTERVAL_STEPS;
		if (checkpoints.has(candidate)) return true;
		while (target - index > CHECKPOINT_INTERVAL_STEPS) {
			sample((index + CHECKPOINT_INTERVAL_STEPS) * MOTION_STEP_MS, start);
			if (performance.now() >= deadline) return false;
		}
		return true;
	}
	return Object.assign(sample, { prepare });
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
