import type { CursorTelemetryPoint } from "../types";

type Press = { down: CursorTelemetryPoint; up?: CursorTelemetryPoint; previous?: Press };
type Index = { length: number; presses: Press[]; buttons: Map<number, Press[]> };
const indexes = new WeakMap<CursorTelemetryPoint[], Index>();

export function isCursorPress(sample: { interactionType?: string }) {
	return (
		sample.interactionType === "click" ||
		sample.interactionType === "double-click" ||
		sample.interactionType === "right-click" ||
		sample.interactionType === "middle-click"
	);
}

/** Mouse button behind a press: 1 left, 2 right, 3 middle. */
export function getCursorPressButton(sample: CursorTelemetryPoint) {
	return (
		sample.mouseButton ??
		(sample.interactionType === "right-click"
			? 2
			: sample.interactionType === "middle-click"
				? 3
				: 1)
	);
}

/** Build once per telemetry array; frame lookups also work when seeking backwards. */
function pressIndex(samples: CursorTelemetryPoint[]) {
	const cached = indexes.get(samples);
	if (cached?.length === samples.length) return cached;
	const presses: Press[] = [];
	const active = new Map<number, Press>();
	const buttons = new Map<number, Press[]>();
	for (const sample of samples) {
		if (isCursorPress(sample)) {
			const button = getCursorPressButton(sample);
			const previous = active.get(button);
			// Old unpaired clicks are pulses; only known downs imply a held button.
			if (previous?.down.mouseButton) previous.up = sample;
			const group = buttons.get(button) ?? [];
			const press = { down: sample, previous: group[group.length - 1] };
			presses.push(press);
			group.push(press);
			buttons.set(button, group);
			active.set(button, press);
		} else if (sample.interactionType === "mouseup") {
			// Old recordings did not identify which button was released.
			for (const [button, press] of active) {
				if (sample.mouseButton && sample.mouseButton !== button) continue;
				press.up = sample;
				active.delete(button);
			}
		}
	}
	const index = { length: samples.length, presses, buttons };
	indexes.set(samples, index);
	return index;
}

function firstPressAfter(presses: Press[], timeMs: number) {
	let lo = 0;
	let hi = presses.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (presses[mid].down.timeMs <= timeMs) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function latestPress(presses: Press[], timeMs: number) {
	return presses[firstPressAfter(presses, timeMs) - 1];
}

export function getSurroundingCursorPresses(samples: CursorTelemetryPoint[], timeMs: number) {
	const { presses } = pressIndex(samples);
	const next = firstPressAfter(presses, timeMs);
	return { previous: presses[next - 1]?.down, next: presses[next]?.down };
}

/** A held button is one interaction, including its full drag before release. */
export function getCursorPressIntervals(samples: CursorTelemetryPoint[], recordingEndMs: number) {
	return pressIndex(samples).presses.map(({ down, up }) => ({
		down,
		up,
		endTimeMs: up?.timeMs ?? (down.mouseButton ? recordingEndMs : down.timeMs),
	}));
}

export function getLatestCursorPress(samples: CursorTelemetryPoint[], timeMs: number) {
	return latestPress(pressIndex(samples).presses, timeMs)?.down;
}

export function getCursorPressState(
	samples: CursorTelemetryPoint[],
	timeMs: number,
	bounceMs: number,
) {
	const index = pressIndex(samples);
	let press = latestPress(index.presses, timeMs);
	// Check each button independently: releasing right must not release held left.
	let held: Press | undefined;
	let latestTransition = press?.down.timeMs ?? -Infinity;
	for (const group of index.buttons.values()) {
		const candidate = latestPress(group, timeMs);
		const transition =
			candidate?.up && candidate.up.timeMs <= timeMs
				? candidate.up.timeMs
				: (candidate?.down.timeMs ?? -Infinity);
		if (candidate && transition >= latestTransition) {
			press = candidate;
			latestTransition = transition;
		}
		if (
			candidate &&
			(candidate.up || candidate.down.mouseButton) &&
			(!candidate.up || timeMs < candidate.up.timeMs) &&
			(!held || candidate.down.timeMs >= held.down.timeMs)
		)
			held = candidate;
	}
	if (held) press = held;
	if (!press)
		return {
			sample: null,
			downSample: null,
			pressed: false,
			ageMs: Infinity,
			bounceProgress: 0,
			releaseAgeMs: null,
		};
	const ageMs = Math.max(0, timeMs - press.down.timeMs);
	const hasReleaseTracking = Boolean(press.up || press.down.mouseButton);
	const pressed = hasReleaseTracking && (!press.up || timeMs < press.up.timeMs);
	const releaseAgeMs = press.up && !pressed ? timeMs - press.up.timeMs : null;
	const duration = Math.max(1, bounceMs);
	// A quick squeeze and a softer return. Even a sub-frame tap reaches full
	// compression at release. Only old clicks without an up need a synthetic release.
	const attackMs = duration / 4;
	const recoveryMs = duration - attackMs;
	const downMs = press.down.timeMs;
	const upMs = press.up?.timeMs ?? (hasReleaseTracking ? Infinity : downMs + attackMs);
	const attack = Math.min(attackMs, upMs - downMs);
	const recovery = (elapsed: number) => Math.max(0, 1 - elapsed / recoveryMs) ** 2;
	// A second press interrupts the return at its current size, including on seek.
	let remaining = 1;
	let at = downMs;
	for (let prior = press.previous; prior; prior = prior.previous) {
		const release = prior.up?.timeMs ?? prior.down.timeMs + attackMs;
		if (at >= release) {
			remaining *= 1 - recovery(at - release);
			break;
		}
		// Legacy pulses can interrupt an earlier squeeze before its synthetic release.
		remaining *= (1 - (at - prior.down.timeMs) / attackMs) ** 2;
		at = prior.down.timeMs;
	}
	const bounceProgress =
		timeMs >= upMs
			? recovery(timeMs - upMs)
			: 1 - remaining * Math.max(0, 1 - ageMs / attack) ** 2;
	return {
		sample: press.up && !pressed ? press.up : press.down,
		downSample: press.down,
		pressed,
		ageMs,
		bounceProgress,
		releaseAgeMs,
	};
}

/** Shared by preview, canvas and native export. Progress is compression from 0 to 1. */
export function cursorBounceScale(progress: number, amount: number) {
	return Math.max(0.72, 1 - progress * 0.08 * Math.max(0, amount));
}
