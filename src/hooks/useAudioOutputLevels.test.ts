import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AudioOutputLevelEvent,
	mergeAudioOutputLevels,
	normalizeAudioOutputLevelEvent,
	subscribeToAudioOutputLevels,
} from "./useAudioOutputLevels";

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

describe("audio meter subscription recovery", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	function setup() {
		let emit!: (events: AudioOutputLevelEvent[]) => void;
		const unsubscribe = vi.fn();
		const api = {
			onAudioOutputLevel: (listener: typeof emit) => {
				emit = listener;
				return unsubscribe;
			},
			startAudioOutputLevelMonitor: vi.fn(async () => ({ success: true })),
			stopAudioOutputLevelMonitor: vi.fn(async () => ({ success: true })),
		};
		const levels = vi.fn();
		return {
			api,
			levels,
			unsubscribe,
			send: (events: AudioOutputLevelEvent[]) => emit(events),
		};
	}

	it("backs off after startup failures and recovers without reopening the picker", async () => {
		const { api, levels, send } = setup();
		const start = api.startAudioOutputLevelMonitor;
		start.mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("IPC"));
		const dispose = subscribeToAudioOutputLevels(api, levels);
		await vi.advanceTimersByTimeAsync(499);
		expect(start).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(1000);
		expect(start).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(start).toHaveBeenCalledTimes(3);
		const reading = { deviceId: "usb", rms: 0.2, peak: 0.5, level: 50 };
		send([reading]);
		expect(levels).toHaveBeenCalledWith([reading]);
		send([{ ...reading, unavailable: true }]);
		await vi.advanceTimersByTimeAsync(10000);
		expect(start).toHaveBeenCalledTimes(3);
		send([]);
		send([]);
		await vi.advanceTimersByTimeAsync(500);
		expect(start).toHaveBeenCalledTimes(4);
		dispose();
	});

	it.each([0, 100])("cancels retries when closed after %i ms", async (elapsed) => {
		const { api, levels, send, unsubscribe } = setup();
		api.startAudioOutputLevelMonitor.mockResolvedValueOnce({ success: false });
		const dispose = subscribeToAudioOutputLevels(api, levels);
		if (elapsed) await vi.advanceTimersByTimeAsync(elapsed);
		dispose();
		send([]);
		await vi.advanceTimersByTimeAsync(20000);
		expect(levels).not.toHaveBeenCalled();
		expect(api.startAudioOutputLevelMonitor).toHaveBeenCalledOnce();
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(api.stopAudioOutputLevelMonitor).toHaveBeenCalledOnce();
	});
});
