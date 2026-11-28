import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AudioLevelMeterOptions } from "@/hooks/useAudioLevelMeter";
import { RecordingMicLevel } from "./RecordingMicLevel";

const meterCalls: AudioLevelMeterOptions[] = [];
vi.mock("@/hooks/useAudioLevelMeter", () => ({
	useAudioLevelMeter: (options: AudioLevelMeterOptions) => {
		meterCalls.push(options);
		return { level: 0, status: "monitoring" };
	},
}));
vi.mock("@/contexts/I18nContext", () => ({ useScopedT: () => (key: string) => key }));

function meterOptionsFor(
	deviceId: string | undefined,
	paused: boolean,
	track?: MediaStreamTrack | null,
) {
	meterCalls.length = 0;
	renderToString(createElement(RecordingMicLevel, { deviceId, track, paused }));
	return meterCalls.at(-1);
}

// useAudioLevelMeter reopens getUserMedia only when its options change, so equal
// options across pause and resume mean the meter keeps the stream it opened.
describe("recording HUD mic meter", () => {
	it("keeps the default-device stream open across a pause, so a changed default can't move it", () => {
		const recording = meterOptionsFor(undefined, false);
		expect(recording).toEqual({ enabled: true, deviceId: undefined, smoothingFactor: 0.5 });
		expect(meterOptionsFor(undefined, true)).toEqual(recording);
		expect(meterOptionsFor(undefined, false)).toEqual(recording);
		expect(meterOptionsFor("default", true)).toEqual(recording);
	});

	it("meters an explicitly selected microphone exactly, paused or not", () => {
		expect(meterOptionsFor("usb-mic", false)?.deviceId).toBe("usb-mic");
		expect(meterOptionsFor("usb-mic", true)).toEqual(meterOptionsFor("usb-mic", false));
	});

	it("meters the recording's own mic track when capture opened one", () => {
		const track = { id: "recorded" } as MediaStreamTrack;
		expect(meterOptionsFor(undefined, false, track)?.track).toBe(track);
		expect(meterOptionsFor(undefined, true, track)).toEqual(
			meterOptionsFor(undefined, false, track),
		);
	});

	it("shows no level while paused", () => {
		const html = renderToString(
			createElement(RecordingMicLevel, { deviceId: undefined, paused: true }),
		);
		expect(html).toContain('aria-valuenow="0"');
		expect(html).not.toContain("data-active");
	});
});
