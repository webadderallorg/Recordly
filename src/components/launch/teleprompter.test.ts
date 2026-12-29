import { describe, expect, it, vi } from "vitest";
import {
	clampTeleprompterOffset,
	DEFAULT_TELEPROMPTER_SETTINGS,
	getTeleprompterScrollDelta,
	INITIAL_VOICE_SCROLL_STATE,
	nextVoiceScrollState,
	parseTeleprompterSettings,
	syncTeleprompterProtection,
	teleprompterPlaybackChange,
} from "./teleprompter";

describe("teleprompter settings", () => {
	it("falls back to defaults for missing or corrupt storage", () => {
		expect(parseTeleprompterSettings(null)).toEqual(DEFAULT_TELEPROMPTER_SETTINGS);
		expect(parseTeleprompterSettings("{not json")).toEqual(DEFAULT_TELEPROMPTER_SETTINGS);
	});

	it("keeps valid values and clamps out-of-range numbers", () => {
		expect(
			parseTeleprompterSettings(
				JSON.stringify({
					enabled: true,
					script: "Hi",
					speed: 99,
					fontSize: 2,
					mirrored: "x",
				}),
			),
		).toEqual({
			enabled: true,
			script: "Hi",
			speed: 10,
			fontSize: 16,
			mirrored: false,
			voiceActivated: false,
			voiceSensitivity: "medium",
		});
	});

	it("keeps voice settings and rejects unknown sensitivity", () => {
		expect(
			parseTeleprompterSettings(
				JSON.stringify({ voiceActivated: true, voiceSensitivity: "high" }),
			),
		).toMatchObject({ voiceActivated: true, voiceSensitivity: "high" });
		expect(
			parseTeleprompterSettings(JSON.stringify({ voiceSensitivity: "extreme" })),
		).toMatchObject({ voiceSensitivity: "medium" });
	});

	it("scrolls faster at higher speeds and never backwards", () => {
		expect(getTeleprompterScrollDelta(5, 1000)).toBeGreaterThan(
			getTeleprompterScrollDelta(1, 1000),
		);
		expect(getTeleprompterScrollDelta(5, -16)).toBe(0);
	});

	it("gates scrolling on mic level with a hold after speech", () => {
		const quiet = nextVoiceScrollState(INITIAL_VOICE_SCROLL_STATE, 0, 0, "medium");
		expect(quiet.speaking).toBe(false);

		const speech = nextVoiceScrollState(quiet, 60, 100, "medium");
		expect(speech.speaking).toBe(true);

		// Brief silence inside the hold window keeps scrolling.
		expect(nextVoiceScrollState(speech, 0, 400, "medium").speaking).toBe(true);
		// After the hold expires, scrolling stops.
		expect(nextVoiceScrollState(speech, 0, 600, "medium").speaking).toBe(false);
	});

	it("treats higher sensitivity as a lower speech bar", () => {
		const level = 20;
		expect(nextVoiceScrollState(INITIAL_VOICE_SCROLL_STATE, level, 0, "high").speaking).toBe(
			true,
		);
		expect(nextVoiceScrollState(INITIAL_VOICE_SCROLL_STATE, level, 0, "low").speaking).toBe(
			false,
		);
	});
});

it("keeps a dragged or resized panel accessible on smaller displays", () => {
	const panel = { width: 560, height: 300 };
	const offset = { x: 980, y: 600 };
	expect(clampTeleprompterOffset(offset, panel, { width: 2560, height: 1440 })).toEqual(offset);
	const viewport = { width: 1280, height: 720 };
	expect(clampTeleprompterOffset(offset, panel, viewport)).toEqual({ x: 352, y: 388 });
	expect(
		clampTeleprompterOffset({ x: -980, y: -50 }, { width: 1200, height: 600 }, viewport),
	).toEqual({ x: -32, y: -16 });
});

it("does not close an empty editor, reset the reader or start playback on the first typed character", () => {
	const idle = { recording: false, paused: false };
	const active = { recording: true, paused: false };
	expect(teleprompterPlaybackChange(idle, true, false, false)).toEqual({
		restart: true,
		playing: false,
	});
	expect(teleprompterPlaybackChange(active, true, false, true)).toEqual({
		restart: false,
		playing: undefined,
	});
	expect(teleprompterPlaybackChange(active, true, true, true)).toEqual({
		restart: false,
		playing: false,
	});
	expect(teleprompterPlaybackChange(idle, true, false, true)).toEqual({
		restart: true,
		playing: true,
	});
});

it("clears an inherited exclusion when the HUD reloads with the script disabled", () => {
	const setActive = vi.fn().mockResolvedValue(true);
	const show = vi.fn();
	syncTeleprompterProtection(false, setActive, show);
	expect(setActive.mock.calls).toEqual([[false]]);
	expect(show).not.toHaveBeenCalled();
});
it("never displays a script after failed protection or a late acknowledgement", async () => {
	const setActive = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(true);
	const show = vi.fn();
	const stop = syncTeleprompterProtection(true, setActive, show);
	await vi.waitFor(() => expect(show).toHaveBeenCalledWith(false));
	stop?.();
	const cancel = syncTeleprompterProtection(true, setActive, show);
	cancel?.();
	await Promise.resolve();
	await Promise.resolve();
	expect(show.mock.calls).toEqual([[false]]);
	expect(setActive.mock.calls).toEqual([[true], [false], [true], [false]]);
});

it("preserves Play when leaving Edit before recording, but stops at the end of a take", () => {
	expect(
		teleprompterPlaybackChange({ recording: false, paused: false }, false, false, true),
	).toEqual({ restart: false, playing: undefined });
	expect(
		teleprompterPlaybackChange({ recording: true, paused: false }, false, false, true),
	).toEqual({ restart: false, playing: false });
});
