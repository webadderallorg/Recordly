import { describe, expect, it } from "vitest";
import type { AudioRegion } from "../types";
import { getAudioSpanUpdate } from "./useAudioRegionCommands";

const region: AudioRegion = {
	id: "audio-1",
	startMs: 1000,
	endMs: 6000,
	audioPath: "/tmp/music.mp3",
	volume: 1,
};

describe("getAudioSpanUpdate", () => {
	it("skips the trimmed audio when the start edge is trimmed", () => {
		expect(getAudioSpanUpdate(region, { start: 3000, end: 6000 })).toEqual({
			startMs: 3000,
			endMs: 6000,
			sourceStartMs: 2000,
		});
	});

	it("preserves the source mapping when the start edge is dragged past the file start and back", () => {
		const trimmed = { ...region, ...getAudioSpanUpdate(region, { start: 3000, end: 6000 }) };
		expect(getAudioSpanUpdate(trimmed, { start: 2500, end: 6000 }).sourceStartMs).toBe(1500);

		const extended = getAudioSpanUpdate(trimmed, { start: 0, end: 6000 });
		expect(extended).toEqual({ startMs: 1000, endMs: 6000, sourceStartMs: 0 });
		expect(getAudioSpanUpdate({ ...trimmed, ...extended }, { start: 3000, end: 6000 })).toEqual(
			{
				startMs: 3000,
				endMs: 6000,
				sourceStartMs: 2000,
			},
		);
	});

	it("keeps the source offset when moving or trimming the end", () => {
		const trimmed = { ...region, sourceStartMs: 500 };
		expect(getAudioSpanUpdate(trimmed, { start: 2000, end: 7000 }).sourceStartMs).toBe(500);
		expect(getAudioSpanUpdate(trimmed, { start: 1000, end: 4000 }).sourceStartMs).toBe(500);
	});
});

it("trims and restores matched source time across fast footage, a gap and slow footage", () => {
	const clips = [
		{ id: "fast", startMs: 1000, endMs: 2000, speed: 2 },
		{ id: "slow", startMs: 2500, endMs: 4500, speed: 0.5 },
	];
	const matched = { ...region, matchClipSpeed: true };
	const trim = (start: number) => getAudioSpanUpdate(matched, { start, end: 6000 }, clips);
	expect(trim(2000).sourceStartMs).toBe(2000);
	expect(trim(3500).sourceStartMs).toBe(3000);
	const trimmed = { ...matched, ...trim(3500) };
	expect(getAudioSpanUpdate(trimmed, { start: 1500, end: 6000 }, clips)).toEqual(trim(1500));
	expect(getAudioSpanUpdate(trimmed, { start: 0, end: 6000 }, clips)).toEqual(trim(1000));
	expect(getAudioSpanUpdate(region, { start: 3500, end: 6000 }, clips).sourceStartMs).toBe(2500);
});
