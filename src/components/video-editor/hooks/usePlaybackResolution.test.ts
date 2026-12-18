import { expect, it } from "vitest";
import { createResolutionMonitor } from "./usePlaybackResolution";

it("reduces resolution only under sustained load and recovers more slowly", () => {
	const sample = createResolutionMonitor();
	let now = 1000;
	let scale = sample(now);
	function run(seconds: number, fps: number, blocked = false) {
		const start = now;
		for (let frame = 1; frame <= fps * seconds; frame++) {
			now = start + (frame * 1000) / fps;
			scale = sample(now, blocked);
		}
		return scale;
	}
	expect(run(3, 60)).toBe(1);
	expect(run(1, 35)).toBe(1);
	expect(run(1, 60)).toBe(1);
	expect(run(3, 25, true)).toBe(1);
	expect(run(3, 35)).toBe(0.75);
	expect(run(3, 35)).toBe(0.5);
	expect(run(3, 60)).toBe(0.5);
	expect(run(3, 60)).toBe(0.75);
	expect(run(10, 60)).toBe(1);
});
