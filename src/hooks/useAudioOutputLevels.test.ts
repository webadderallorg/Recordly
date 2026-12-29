import { describe, expect, it } from "vitest";
import { mergeAudioOutputLevels, normalizeAudioOutputLevelEvent } from "./useAudioOutputLevels";

describe("system audio level mapping", () => {
	it("normalizes a valid event under its exact device ID", () => {
		const event = normalizeAudioOutputLevelEvent({
			deviceId: "speaker-1",
			rms: 0.2,
			peak: 0.4,
			level: 40,
		});

		expect(event).toEqual({
			deviceId: "speaker-1",
			rms: 0.2,
			peak: 0.4,
			level: 40,
		});
		expect(mergeAudioOutputLevels({}, [event])).toEqual({ "speaker-1": 40 });
	});

	it("rejects malformed events and clamps out-of-range levels", () => {
		expect(normalizeAudioOutputLevelEvent({ deviceId: "", level: 40 })).toBeNull();
		expect(
			normalizeAudioOutputLevelEvent({ deviceId: "speaker-1", level: Number.NaN }),
		).toBeNull();
		expect(
			normalizeAudioOutputLevelEvent({
				deviceId: "speaker-1",
				rms: 0,
				peak: 0,
				level: 150,
			}),
		).toMatchObject({ deviceId: "speaker-1", level: 100 });
	});

	it("does not mutate previous device entries", () => {
		const previous = { "speaker-1": 20 };
		const next = mergeAudioOutputLevels(previous, [
			null,
			{
				deviceId: "speaker-2",
				rms: 0.1,
				peak: 0.1,
				level: 10,
			},
			{ deviceId: "speaker-3", level: 40, rms: 0.2, peak: 0.4 },
		]);

		expect(previous).toEqual({ "speaker-1": 20 });
		expect(next).toEqual({ "speaker-1": 20, "speaker-2": 10, "speaker-3": 40 });
	});
});

it("removes stale readings during recovery and restores zero when silent", () => {
	const silent = { deviceId: "usb", level: 0, rms: 0, peak: 0 };
	const unavailable = mergeAudioOutputLevels({ usb: 90, speaker: 20 }, [
		{ ...silent, unavailable: true },
	]);
	expect(unavailable).toEqual({ speaker: 20 });
	expect(mergeAudioOutputLevels(unavailable, [silent])).toEqual({ usb: 0, speaker: 20 });
});

it("drops every stale endpoint when the monitor stops", () => {
	expect(mergeAudioOutputLevels({ default: 38, usb: 85 }, [])).toEqual({});
});
