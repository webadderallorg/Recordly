import { isFocusedCursorMotion } from "../cursorMotionPresets";
import type { CropRegion, CursorTelemetryPoint } from "../types";
import { getSurroundingCursorPresses } from "./cursorPress";
import { CURSOR_TIME_DISCONTINUITY_MS, type CursorRenderConfig } from "./cursorRenderConfig";
import { projectCursorPositionToViewport } from "./cursorViewport";
import {
	type CursorSpringTuning,
	createSpringState,
	getCursorSpringConfig,
	resetSpringState,
	stepSpringValue,
} from "./motionSmoothing";

const PRESS_APPROACH_MS = 150;

/**
 * Manages a smoothed cursor state that chases the interpolated target.
 */
export class SmoothedCursorState {
	public x = 0.5;
	public y = 0.5;
	public trail: Array<{ x: number; y: number }> = [];
	private smoothingFactor: number;
	private springTuning: CursorSpringTuning;
	private trailLength: number;
	private initialized = false;
	private lastTimeMs: number | null = null;
	private xSpring = createSpringState(0.5);
	private ySpring = createSpringState(0.5);

	constructor(
		config: Pick<CursorRenderConfig, "smoothingFactor" | "trailLength" | "springTuning">,
	) {
		this.smoothingFactor = config.smoothingFactor;
		this.springTuning = config.springTuning;
		this.trailLength = config.trailLength;
	}

	update(
		targetX: number,
		targetY: number,
		timeMs: number,
		samples?: CursorTelemetryPoint[],
		sourceCrop?: CropRegion,
	): void {
		if (
			!this.initialized ||
			this.smoothingFactor <= 0 ||
			(this.lastTimeMs !== null && timeMs < this.lastTimeMs)
		) {
			this.snapTo(targetX, targetY, timeMs);
			return;
		}

		let approach = 0;
		if (samples && isFocusedCursorMotion(this.smoothingFactor, this.springTuning)) {
			if (timeMs === this.lastTimeMs) return;
			const { previous, next } = getSurroundingCursorPresses(samples, timeMs);
			// A press between frames belongs to the first frame that shows its effect.
			if (
				previous &&
				this.lastTimeMs !== null &&
				previous.timeMs > this.lastTimeMs &&
				timeMs - this.lastTimeMs <= CURSOR_TIME_DISCONTINUITY_MS
			) {
				const press = projectCursorPositionToViewport(previous, sourceCrop);
				if (press.visible) {
					this.snapTo(press.cx, press.cy, timeMs);
					return;
				}
			}
			if (
				next &&
				next.timeMs - timeMs < PRESS_APPROACH_MS &&
				projectCursorPositionToViewport(next, sourceCrop).visible
			) {
				// Fade out lag along the recorded path, without cutting corners toward a future point.
				const t = 1 - (next.timeMs - timeMs) / PRESS_APPROACH_MS;
				approach = t * t * (3 - 2 * t);
			}
		}

		this.trail.unshift({ x: this.x, y: this.y });
		if (this.trail.length > this.trailLength) {
			this.trail.length = this.trailLength;
		}

		const deltaMs =
			this.lastTimeMs === null ? 1000 / 60 : Math.max(1, timeMs - this.lastTimeMs);
		this.lastTimeMs = timeMs;

		const springConfig = getCursorSpringConfig(this.smoothingFactor, this.springTuning);
		this.x = stepSpringValue(this.xSpring, targetX, deltaMs, springConfig);
		this.y = stepSpringValue(this.ySpring, targetY, deltaMs, springConfig);
		this.x += (targetX - this.x) * approach;
		this.y += (targetY - this.y) * approach;
	}

	setSmoothingFactor(smoothingFactor: number): void {
		this.smoothingFactor = smoothingFactor;
	}

	setSpringTuning(springTuning: CursorSpringTuning): void {
		this.springTuning = springTuning;
	}

	snapTo(targetX: number, targetY: number, timeMs: number): void {
		this.x = targetX;
		this.y = targetY;
		this.initialized = true;
		this.lastTimeMs = timeMs;
		this.xSpring.value = targetX;
		this.ySpring.value = targetY;
		this.xSpring.velocity = 0;
		this.ySpring.velocity = 0;
		this.xSpring.initialized = true;
		this.ySpring.initialized = true;
		this.trail = [];
	}

	reset(): void {
		this.initialized = false;
		this.lastTimeMs = null;
		this.trail = [];
		resetSpringState(this.xSpring, this.x);
		resetSpringState(this.ySpring, this.y);
	}
}
