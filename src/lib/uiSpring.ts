import { spring } from "motion";

export const UI_SPRING_DURATION = 250;
export const uiEntrance = {
	duration: UI_SPRING_DURATION / 1000,
	ease: [0.22, 1, 0.36, 1],
} as const;

const frequency = 30;
export const uiSpring = {
	type: "spring",
	stiffness: frequency ** 2,
	damping: 2 * frequency,
} as const;

// Critical damping keeps constrained dimensions within their layout bounds.
export function uiSpringEasing(velocity = 0) {
	const progress = spring({ ...uiSpring, keyframes: [0, 1], velocity });

	// Sample the spring once so the browser can animate without a JS frame loop.
	const samples = 30;
	const stops = Array.from({ length: samples - 1 }, (_, i) =>
		progress.next(((i + 1) * UI_SPRING_DURATION) / samples).value.toFixed(5),
	);
	return `linear(0, ${stops.join(", ")}, 1)`;
}

export const springTiming = { duration: UI_SPRING_DURATION, easing: uiSpringEasing() };
