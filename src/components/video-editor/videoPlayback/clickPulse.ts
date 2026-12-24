import type { ClickPulseStyle } from "../types";

type Mark = { x: number; y: number; alpha: number; width: number; radius: number };

// Geometry in cursor units, evaluated at the playhead. No random state or frame history.
export function clickPulse(effect: ClickPulseStyle, remaining: number): Mark[] {
	if (remaining <= 0) return [];
	const marks: Mark[] = [];
	const t = 1 - remaining;
	const travel = 1 - remaining ** 3;
	const fade = 1 - t * t;
	function circle(radius: number, width: number, alpha: number, x = 0, y = 0) {
		if (radius > 0 && alpha > 0) marks.push({ x, y, radius, width, alpha });
	}
	switch (effect) {
		case "ripple": {
			// Open the center while the outer edge slows down.
			const outer = 0.18 + 1.7 * travel;
			const width = Math.min(outer, 0.48 * remaining ** 2 + 0.035);
			circle(outer - width / 2, width, fade);
			break;
		}
		case "ink":
			circle(0.58 * fade, 0, fade);
			for (let i = 0; i < 14; i++) {
				const angle = i * 2.4;
				const distance = (0.6 + (1.2 * ((i * 7) % 13)) / 13) * travel;
				circle(
					(0.085 + 0.055 * (i % 4)) * fade,
					0,
					fade,
					distance * Math.cos(angle),
					distance * Math.sin(angle) + 0.32 * t * t,
				);
			}
			break;
	}
	return marks;
}
