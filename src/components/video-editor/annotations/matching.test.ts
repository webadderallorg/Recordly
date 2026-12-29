import { expect, it } from "vitest";
import { matchDetections } from "./matching";

const text = (y: number, key = "label") => ({
	kind: "text" as const,
	key,
	x: 0.2,
	y,
	width: 0.1,
	height: 0.04,
});

it("uses scrolling text to disambiguate duplicate OCR labels and discards their hashes", () => {
	const runs = matchDetections(
		[
			{ timeMs: 1200, boxes: [text(0.2), text(0.4), text(0.5, "anchor")] },
			{ timeMs: 1300, boxes: [text(0.21), text(0.01), text(0.31, "anchor")] },
		],
		1350,
	);
	expect(runs).toHaveLength(3);
	expect(runs[0].samples[1].y).toBeCloseTo(0.0025);
	expect(runs[1].samples[1].y).toBeCloseTo(0.2025);
	expect(runs[0]).toMatchObject({ startMs: 1200, endMs: 1350 });
	expect(JSON.stringify(runs)).not.toContain("anchor");
});

it("keeps scrolling text on one track when OCR changes the identity", () => {
	const runs = matchDetections(
		[
			{ timeMs: 0, boxes: [text(0.42, "email"), text(0.58, "phone")] },
			{ timeMs: 100, boxes: [text(0.57, "phone"), text(0.41, "alternate")] },
			{ timeMs: 200, boxes: [text(0.4, "email"), text(0.56, "phone")] },
		],
		300,
	);
	expect(runs.map((run) => run.samples.length)).toEqual([3, 3]);
	expect(runs[0].samples[2].y).toBeCloseTo(0.3925);
});

it("does not recover an OCR change across ambiguous overlaps or distant boxes", () => {
	const runs = matchDetections(
		[
			{ timeMs: 0, boxes: [text(0.2, "old"), text(0.6, "other")] },
			{
				timeMs: 100,
				boxes: [text(0.19, "new"), text(0.21, "another"), text(0.8, "distant")],
			},
		],
		200,
	);
	expect(runs.map((run) => run.samples.length)).toEqual([1, 1, 1, 1, 1]);
});

it("separates reappearances and gaps while protecting the edges of singleton detections", () => {
	const runs = matchDetections(
		[
			{ timeMs: 500, boxes: [] },
			{ timeMs: 600, boxes: [text(0.1)] },
			{ timeMs: 700, boxes: [] },
			{ timeMs: 800, boxes: [text(0.1)] },
			{ timeMs: 1400, boxes: [text(0.1)] },
		],
		1450,
	);
	expect(runs.map((r) => [r.startMs, r.endMs])).toEqual([
		[500, 700],
		[700, 900],
		[1300, 1450],
	]);
});

it("keeps collocated kinds and duplicates independent and clamps padding to the recording", () => {
	const face = { ...text(0), kind: "faces" as const, x: 0 };
	const words = { ...face, kind: "text" as const };
	const runs = matchDetections(
		[
			{ timeMs: 0, boxes: [face, words] },
			{ timeMs: 100, boxes: [words, face, face, { ...face, y: 0.8 }] },
		],
		200,
	);
	expect(runs.map((r) => r.samples.length)).toEqual([2, 2, 1, 1]);
	expect(runs[0].samples[0]).toMatchObject({ x: 0, y: 0 });
	expect(runs[0].samples[0].width).toBeGreaterThan(face.width);
	expect(matchDetections([], 0)).toEqual([]);
});

it("retains tiny detections on all four borders at persistable dimensions", () => {
	const boxes = [0, 0.999].flatMap((x) =>
		[0, 0.999].map((y) => ({ ...text(y), x, width: 0.001, height: 0.001 })),
	);
	const runs = matchDetections([{ timeMs: 0, boxes }], 30);
	expect(runs).toHaveLength(4);
	for (const {
		samples: [box],
	} of runs) {
		expect(box.width).toBeGreaterThanOrEqual(0.01);
		expect(box.height).toBeGreaterThanOrEqual(0.01);
		expect(box.x + box.width).toBeLessThanOrEqual(1);
		expect(box.y + box.height).toBeLessThanOrEqual(1);
	}
});
