import assert from "node:assert/strict";
import test from "node:test";
import { pointerTrack, targets } from "./pointer.mjs";

const point = (timeMs, extra = {}) => ({ timeMs, cx: 0.3, cy: 0.4, ...extra });
const track = (points) => pointerTrack(targets.parse(points), Error);
test("hold, fast repeated click, and immediate move preserve every timestamp", () => {
	const samples = track([
		point(0, { click: true, releaseTimeMs: 1966 }),
		point(1971, { click: true, releaseTimeMs: 1990 }),
		point(1991),
	]);
	assert.deepEqual(
		samples.filter((s) => s.mouseButton).map((s) => [s.timeMs, s.interactionType]),
		[
			[0, "click"],
			[1966, "mouseup"],
			[1971, "click"],
			[1990, "mouseup"],
		],
	);
	assert.ok(samples.every((s, i) => !i || s.timeMs > samples[i - 1].timeMs));
});
test("a drag preserves stalls, turns, and exact endpoints", () => {
	const path = [
		{ offsetMs: 16, progress: 0.25 },
		{ offsetMs: 480, progress: 0.25 },
		{ offsetMs: 525, cx: 0.6, cy: 0.5 },
	];
	const samples = track([
		point(0),
		point(200, { dragTo: { cx: 0.7, cy: 0.4, durationMs: 600, path } }),
		point(801),
	]);
	assert.deepEqual(
		samples
			.filter((s) => s.timeMs >= 200 && s.timeMs <= 800)
			.map((s) => [s.timeMs, Number(s.cx.toFixed(8)), s.cy, s.interactionType]),
		[
			[200, 0.3, 0.4, "click"],
			[216, 0.4, 0.4, "move"],
			[680, 0.4, 0.4, "move"],
			[725, 0.6, 0.5, "move"],
			[800, 0.7, 0.4, "mouseup"],
		],
	);
});
test("invalid times cannot overlap or reorder press and release", () => {
	for (const p of [
		point(10, { click: true, releaseTimeMs: 10 }),
		point(10, { releaseTimeMs: 20 }),
		point(10, { click: true, releaseTimeMs: 200 }),
		...[[11, 5], [0], [100]].map((times) =>
			point(10, {
				dragTo: {
					cx: 0.8,
					cy: 0.5,
					durationMs: 100,
					path: times.map((offsetMs) => ({ offsetMs, progress: 0.5 })),
				},
			}),
		),
	])
		assert.throws(() => track([p, point(200)]));
});
