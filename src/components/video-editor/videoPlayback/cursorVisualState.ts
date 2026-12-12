import type {
	CursorClickEffectStyle,
	CursorStyle,
	CursorTelemetryPoint,
	ResolvedClickEffect,
} from "../types";
import { getCursorPressButton, getCursorPressState } from "./cursorPress";
import { resolvePixelGlovePose } from "./pixelGloveMotion";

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

		if (!sample.cursorType) {
			continue;
		}

		if (
			sample.interactionType === "click" ||
			sample.interactionType === "double-click" ||
			sample.interactionType === "right-click" ||
			sample.interactionType === "middle-click"
		) {
			continue;
		}

		return sample.cursorType;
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
	const clickEffectAgeMs = press.ageMs - clickBounceDuration * 0.5;
	let clickProgress = press.pressed
		? 0.75
		: press.releaseAgeMs !== null
			? 0.75 * Math.max(0, 1 - press.releaseAgeMs / clickEffectDurationMs)
			: clickEffectAgeMs >= 0
				? Math.max(0, 1 - clickEffectAgeMs / clickEffectDurationMs)
				: 0;
	if ((clickEffect === "ripple" || clickEffect === "burst") && press.sample) {
		// Each click is a short expanding pulse that fades completely, even
		// when the mouse remains held. Time-based progress also supports seeking.
		clickProgress = Math.max(0, 1 - press.ageMs / (clickEffectDurationMs * 0.5));
	}
	return {
		cursorType: resolvePixelGlovePose(
			style,
			findLatestStableCursorType(samples, timeMs),
			press.pressed ? 0 : press.ageMs,
			clickBounceDuration,
			clickBounce,
		),
		clickSample: clickEffect === "burst" ? press.downSample : press.sample,
		clickButton,
		clickBounce,
		isPressed: press.pressed,
		clickBounceProgress: press.bounceProgress,
		clickProgress,
	};
}
