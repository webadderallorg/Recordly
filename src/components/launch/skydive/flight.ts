import { spring } from "motion";

export type Rect = { left: number; top: number; width: number; height: number };

const UNFOLD_DELAY_MS = 190;
/** How far the path swings out to one side, at most. */
const MAX_ARC = 44;

// Tight rest limits: a pill this wide would visibly snap at Motion's defaults.
const rest = { keyframes: [0, 1], restDelta: 0.0005, restSpeed: 0.005 };
const travelSpring = { ...rest, visualDuration: 0.4, bounce: 0.16 };
const unfoldSpring = { ...rest, visualDuration: 0.3, bounce: 0.26 };

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** A circle rises from `from` on a shallow arc, then unfolds into `panel`. */
export function createFlight(from: Rect, panel: Rect) {
	const travel = spring(travelSpring);
	const unfold = spring(unfoldSpring);
	const dx = panel.left + panel.width / 2 - from.left - from.width / 2;
	const dy = panel.top + panel.height / 2 - from.top - from.height / 2;
	const distance = Math.hypot(dx, dy) || 1;
	const arc = Math.min(MAX_ARC, distance * 0.12);

	return (elapsedMs: number) => {
		const moved = travel.next(elapsedMs);
		const unfolded = unfold.next(Math.max(0, elapsedMs - UNFOLD_DELAY_MS));
		const swing = arc * Math.sin(Math.PI * clamp(moved.value));
		return {
			/** Offset of the shape's centre from the panel's. */
			x: (moved.value - 1) * dx + (swing * dy) / distance,
			y: (moved.value - 1) * dy - (swing * dx) / distance,
			width: from.width + (panel.width - from.width) * unfolded.value,
			height: from.height + (panel.height - from.height) * unfolded.value,
			content: clamp((unfolded.value - 0.45) / 0.5),
			done: moved.done && unfolded.done && elapsedMs > UNFOLD_DELAY_MS,
		};
	};
}
