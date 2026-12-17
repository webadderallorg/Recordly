import { isFocusedCursorMotion } from "../cursorMotionPresets";
import type { CursorTelemetryPoint } from "../types";
import { interpolateCursorPosition, isRecordedCursorVisible } from "./cursorPosition";
import { getSurroundingCursorPresses } from "./cursorPress";
import { type CursorRenderConfig, getCursorSwaySpringConfig } from "./cursorRenderConfig";
import { computeCursorSwayRotation } from "./cursorSway";
import { type CursorViewportRect, projectCursorPositionToViewport } from "./cursorViewport";
import { createMotionClock, MOTION_STEP_MS } from "./mediaMotion";
import { createSpringState, getCursorSpringConfig, stepSpringValue } from "./motionSmoothing";
import { SmoothedCursorState } from "./smoothedCursorState";

type Settings = Pick<CursorRenderConfig, "smoothingFactor" | "springTuning" | "sway">;
function buildClock(
	samples: CursorTelemetryPoint[],
	viewport: CursorViewportRect,
	settings: Settings,
) {
	return createMotionClock(() => {
		const smooth = new SmoothedCursorState({ ...settings, trailLength: 0 });
		const spring = createSpringState(0);
		const config = getCursorSwaySpringConfig(settings.smoothingFactor, settings.springTuning);
		let visible = false;
		return (timeMs) => {
			const target = interpolateCursorPosition(samples, timeMs);
			if (!target) {
				visible = false;
				smooth.reset();
				return null;
			}
			const point = projectCursorPositionToViewport(target, viewport.sourceCrop);
			const x = smooth.x,
				y = smooth.y;
			smooth.update(point.cx, point.cy, timeMs, samples, viewport.sourceCrop);
			const dx = visible ? smooth.x - x : 0,
				dy = visible ? smooth.y - y : 0;
			visible = true;
			const rotation = stepSpringValue(
				spring,
				computeCursorSwayRotation(
					dx * viewport.width,
					dy * viewport.height,
					MOTION_STEP_MS,
					settings.sway,
				),
				MOTION_STEP_MS,
				config,
			);
			return { x: smooth.x, y: smooth.y, dx, dy, rotation };
		};
	});
}

export function createCursorMotionSampler() {
	let clock: ReturnType<typeof buildClock> | undefined;
	let last: unknown[] = [];
	let historyMs = 2000;
	return (
		samples: CursorTelemetryPoint[],
		timeMs: number,
		viewport: CursorViewportRect,
		settings: Settings,
	) => {
		const { sourceCrop: crop } = viewport;
		const { stiffnessMultiplier, dampingMultiplier, massMultiplier } = settings.springTuning;
		const keys = [
			samples,
			viewport.width,
			viewport.height,
			crop?.x,
			crop?.y,
			crop?.width,
			crop?.height,
			settings.sway,
			settings.smoothingFactor,
			stiffnessMultiplier,
			dampingMultiplier,
			massMultiplier,
		];
		if (!clock || keys.some((k, i) => k !== last[i])) {
			last = keys;
			clock = buildClock(samples, viewport, settings);
			// Allow 16 time constants for the slowest spring mode on a seek.
			// d/k bounds the overdamped decay time and 2m/d is the oscillatory envelope.
			const { stiffness, damping, mass } = getCursorSpringConfig(
				settings.smoothingFactor,
				settings.springTuning,
			);
			historyMs = Math.max(2000, 16000 * Math.max(damping / stiffness, (2 * mass) / damping));
		}
		// Warm the spring on a distant seek without replaying an entire recording.
		const { a, b, mix, lowerMs, upperMs } = clock(timeMs, (t) => t - historyMs);
		if (!isRecordedCursorVisible(samples, timeMs)) return null;
		// Use exact telemetry for unsmoothed positions and short visible spans
		// between clock ticks. Retain the clock's sway and velocity when available.
		const motion =
			!a || !b
				? (a ?? b)
				: {
						x: a.x + (b.x - a.x) * mix,
						y: a.y + (b.y - a.y) * mix,
						dx: a.dx + (b.dx - a.dx) * mix,
						dy: a.dy + (b.dy - a.dy) * mix,
						rotation: a.rotation + (b.rotation - a.rotation) * mix,
					};
		if (mix !== 1 && isFocusedCursorMotion(settings.smoothingFactor, settings.springTuning)) {
			// A press is a discontinuity, not a movement between clock ticks.
			const { previous, next } = getSurroundingCursorPresses(samples, timeMs);
			if (previous && previous.timeMs > lowerMs) {
				const press = projectCursorPositionToViewport(previous, crop);
				if (press.visible)
					return { ...(b ?? { dx: 0, dy: 0, rotation: 0 }), x: press.cx, y: press.cy };
			}
			if (
				a &&
				next &&
				next.timeMs <= upperMs &&
				projectCursorPositionToViewport(next, crop).visible
			)
				return a;
		}
		if (settings.smoothingFactor <= 0 || !a || !b) {
			const point = interpolateCursorPosition(samples, timeMs);
			if (!point) return null;
			const { cx, cy } = projectCursorPositionToViewport(point, crop);
			return {
				x: cx,
				y: cy,
				dx: motion?.dx ?? 0,
				dy: motion?.dy ?? 0,
				rotation: motion?.rotation ?? 0,
			};
		}
		if (mix === 1) return b;
		return motion;
	};
}
