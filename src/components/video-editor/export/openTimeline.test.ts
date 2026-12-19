import { expect, it } from "vitest";
import { buildOpenTimeline } from "./openTimeline";

const source = {
	name: "Demo",
	sourcePath: "C:\\media\\one #2.mp4",
	duration: 3600,
	frameRate: 29.97,
	clips: [],
	trims: [],
	hasSpeedChanges: false,
};

it("keeps the exact NTSC rate and quantizes absolute cut boundaries", () => {
	const rate = 30000 / 1001;
	const cuts = [0, 1234, 123456, 3600000];
	const timeline = buildOpenTimeline({
		...source,
		clips: cuts.slice(1).map((endMs, i) => ({
			id: String(i),
			startMs: cuts[i],
			endMs,
			speed: 1,
		})),
	});
	const items = timeline.tracks.children[0].children;
	expect(items.map((item) => item.source_range.start_time.value)).toEqual([0, 37, 3700]);
	expect(items[0].source_range.duration.rate).toBe(rate);
	expect(items.reduce((sum, item) => sum + item.source_range.duration.value, 0)).toBe(
		Math.round(3600 * rate),
	);
	expect(items[0].media_references?.DEFAULT_MEDIA.target_url).toBe(
		"file:///C:/media/one%20%232.mp4",
	);
});

it("preserves gaps and the source in-points of reordered clips", () => {
	const timeline = buildOpenTimeline({
		...source,
		frameRate: 30,
		clips: [
			{ id: "b", startMs: 2000, endMs: 3000, sourceStartMs: 0, speed: 1 },
			{ id: "a", startMs: 0, endMs: 1000, sourceStartMs: 4000, speed: 1 },
		],
	});
	const items = timeline.tracks.children[0].children;
	expect(items.map((item) => item.OTIO_SCHEMA)).toEqual(["Clip.2", "Gap.1", "Clip.2"]);
	expect(items.map((item) => item.source_range.start_time.value)).toEqual([120, 0, 0]);
	expect(items.map((item) => item.source_range.duration.value)).toEqual([30, 30, 30]);
});

it("closes legacy trims without leaving empty space", () => {
	const timeline = buildOpenTimeline({
		...source,
		duration: 3,
		frameRate: 25,
		trims: [{ id: "trim", startMs: 1000, endMs: 2000 }],
	});
	const items = timeline.tracks.children[0].children;
	expect(items.map((item) => item.source_range.start_time.value)).toEqual([0, 50]);
	expect(items.map((item) => item.source_range.duration.value)).toEqual([25, 25]);
});

it("refuses unsupported retiming, empty edits and invalid source timing", () => {
	expect(() => buildOpenTimeline({ ...source, hasSpeedChanges: true })).toThrow();
	expect(() =>
		buildOpenTimeline({ ...source, clips: [{ id: "x", startMs: 0, endMs: 100, speed: 2 }] }),
	).toThrow();
	expect(() =>
		buildOpenTimeline({
			...source,
			duration: 1,
			trims: [{ id: "x", startMs: 0, endMs: 1000 }],
		}),
	).toThrow();
	expect(() => buildOpenTimeline({ ...source, frameRate: 0 })).toThrow();
});
