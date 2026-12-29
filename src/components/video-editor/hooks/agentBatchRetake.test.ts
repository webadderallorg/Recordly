import { expect, it } from "vitest";
import { rippleRegions } from "../clipSequence";
import { DEFAULT_ANNOTATION_STYLE } from "../types";
import { planRetake } from "./agentBatchRetake";

it("keeps the tracking clock through a trim, speed change and shorter retake", () => {
	const clip = { id: "a", startMs: 0, endMs: 2000, speed: 1 };
	const key = { atMs: 0, dx: 0, dy: 0, width: 20, height: 10 };
	const mask = {
		id: "mask",
		startMs: 200,
		endMs: 1800,
		content: "",
		position: { x: 10, y: 20 },
		size: { width: 20, height: 10 },
		style: DEFAULT_ANNOTATION_STYLE,
		zIndex: 1,
		type: "blur" as const,

		maskTrack: { offsetMs: 50, rate: 1.5, keys: [key, { ...key, atMs: 3000, dx: 30 }] },
	};
	const fast = { ...clip, sourceStartMs: 400, endMs: 800, speed: 2 };
	const [trimmed] = rippleRegions([mask], [clip], [fast]);
	expect(trimmed.maskTrack).toMatchObject({ offsetMs: 350, rate: 3 });
	const { annotationRegions } = planRetake(
		{
			annotationRegions: [trimmed],
			clipRegions: [fast],
			zoomRegions: [],
			audioRegions: [],
			sourceAudioTrackSettingsByClip: {},
		},
		{ startMs: 100, endMs: 300 },
		{ id: "new", startMs: 0, endMs: 120, speed: 1 },
	);
	expect(annotationRegions).toMatchObject([
		{ startMs: 0, endMs: 100, maskTrack: { offsetMs: 350, rate: 3 } },
		{ startMs: 220, endMs: 620, maskTrack: { offsetMs: 1250, rate: 3 } },
	]);
	expect(mask.maskTrack.offsetMs).toBe(50);
});
