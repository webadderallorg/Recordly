import { activeTypingSamples, isCursorCaptureActive } from "../state";
import {
	captureTypingBurst,
	getCursorCaptureElapsedMs,
	getNormalizedCursorPoint,
	isCursorCapturePaused,
} from "./telemetry";
import { MAX_TYPING_SECONDS } from "./typing";

// Session-local threshold only. The keyboard event itself is never inspected.
export function createTypingActivityListener() {
	let samples = activeTypingSamples;
	let second = -1;
	let hits = 0;
	return () => {
		if (
			!isCursorCaptureActive ||
			isCursorCapturePaused() ||
			activeTypingSamples.length >= MAX_TYPING_SECONDS
		)
			return;
		const elapsedMs = getCursorCaptureElapsedMs();
		const timeMs = Math.floor(elapsedMs / 1000) * 1000;
		// A delayed pause replaces the sample array and may roll back this bucket.
		if (timeMs !== second || samples !== activeTypingSamples) {
			samples = activeTypingSamples;
			second = timeMs;
			hits = 0;
		}
		if (hits === 3 || ++hits < 3) return;
		const point = getNormalizedCursorPoint();
		if (!point || timeMs <= (activeTypingSamples[activeTypingSamples.length - 1]?.timeMs ?? -1))
			return;
		captureTypingBurst({ timeMs: elapsedMs, cx: point.cx, cy: point.cy });
	};
}
