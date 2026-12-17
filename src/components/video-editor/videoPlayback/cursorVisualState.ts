import type {
	CursorClickEffectStyle,
	CursorStyle,
	CursorTelemetryPoint,
	ResolvedClickEffect,
} from "../types";
import { isClickPulse } from "../types";
import { cursorBounceScale, getCursorPressButton, getCursorPressState } from "./cursorPress";
import { resolvePixelGlovePose } from "./pixelGloveMotion";

export function clickEffectProgress(
	effect: CursorClickEffectStyle,
	durationMs: number,
	elapsedMs: number,
) {
	const fast = isClickPulse(effect) || effect === "water-ripple" || effect === "burst";
	return Math.max(0, 1 - elapsedMs / Math.max(1, fast ? durationMs * 0.5 : durationMs));
}

const LONG_HOLD_MS = 1500;

export function findLatestSample(samples: CursorTelemetryPoint[], timeMs: number) {
	if (samples.length === 0) return null;

	let lo = 0;
	let hi = samples.length - 1;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (samples[mid].timeMs <= timeMs) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}

	return samples[lo]?.timeMs <= timeMs ? samples[lo] : null;
}

// Ignore transient re-types during clicks, but keep mouse-up samples.
export function hasStableCursorType(sample: CursorTelemetryPoint) {
	return (
		Boolean(sample.cursorType) &&
		sample.interactionType !== "click" &&
		sample.interactionType !== "double-click" &&
		sample.interactionType !== "right-click" &&
		sample.interactionType !== "middle-click"
	);
}

export function findLatestStableCursorType(samples: CursorTelemetryPoint[], timeMs: number) {
	// Binary search to find position at timeMs, then scan backwards
	let lo = 0;
	let hi = samples.length - 1;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (samples[mid].timeMs <= timeMs) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}

	// Scan backwards from the position to find a sample with cursorType
	// Skip click events only (not mouseup) to avoid transient re-type during clicks
	for (let index = lo; index >= 0; index -= 1) {
		const sample = samples[index];
		if (sample.timeMs > timeMs) {
			continue;
		}

		if (!hasStableCursorType(sample)) continue;
		return sample.cursorType ?? "arrow";
	}

	return findLatestSample(samples, timeMs)?.cursorType ?? "arrow";
}

export function getCursorVisualState(
	samples: CursorTelemetryPoint[],
	timeMs: number,
	sharedClickBounceDuration: number,
	sharedClickEffectDurationMs: number,
	style?: CursorStyle,
	sharedClickBounce = 1,
	sharedClickEffect: CursorClickEffectStyle = "none",
	/** Settings of the button behind a press; omit to use the shared ones for every button. */
	resolveClickEffect?: (
		mouseButton: number,
	) => Pick<ResolvedClickEffect, "effect" | "durationMs" | "bounce" | "bounceDurationMs">,
	stableTypes?: CursorTelemetryPoint[],
) {
	const sharedPress = getCursorPressState(samples, timeMs, sharedClickBounceDuration);
	const clickButton = sharedPress.downSample ? getCursorPressButton(sharedPress.downSample) : 1;
	const resolved = resolveClickEffect?.(clickButton);
	const clickEffect = resolved?.effect ?? sharedClickEffect;
	const clickEffectDurationMs = resolved?.durationMs ?? sharedClickEffectDurationMs;
	const clickBounce = resolved?.bounce ?? sharedClickBounce;
	const clickBounceDuration = resolved?.bounceDurationMs ?? sharedClickBounceDuration;
	// The bounce timing depends on the pressed button, so re-read the press with its own duration.
	const press =
		clickBounceDuration === sharedClickBounceDuration
			? sharedPress
			: getCursorPressState(samples, timeMs, clickBounceDuration);
	// Short taps keep playing the original effect. A long drag gets a second
	// effect anchored at mouse-up, even when seeking straight into its fade.
	const clickSample =
		press.sample?.interactionType === "mouseup" &&
		press.downSample &&
		press.sample.timeMs - press.downSample.timeMs >= LONG_HOLD_MS
			? press.sample
			: press.downSample;
	const clickProgress = clickSample
		? clickEffectProgress(clickEffect, clickEffectDurationMs, timeMs - clickSample.timeMs)
		: 0;
	return {
		cursorType: resolvePixelGlovePose(
			style,
			stableTypes
				? (findLatestSample(stableTypes, timeMs)?.cursorType ??
						findLatestSample(samples, timeMs)?.cursorType ??
						"arrow")
				: findLatestStableCursorType(samples, timeMs),
			press.pressed ? 0 : press.ageMs,
			clickBounceDuration,
			clickBounce,
		),
		clickSample,
		clickButton,
		clickBounce,
		isPressed: press.pressed,
		bounceScale: cursorBounceScale(press.bounceProgress, clickBounce),
		clickProgress,
	};
}
