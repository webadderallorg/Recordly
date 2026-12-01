import { afterEach, describe, expect, it, vi } from "vitest";
import { openAudioLevelStream } from "./useAudioLevelMeter";

class FakeMediaStream {
	constructor(public tracks: MediaStreamTrack[]) {}
	getTracks() {
		return this.tracks;
	}
}

const fakeTrack = (id: string) => {
	const track = { id, clone: vi.fn(), stop: vi.fn() };
	track.clone.mockImplementation(() => ({ id: `${id}-clone`, stop: vi.fn() }));
	return track as unknown as MediaStreamTrack & { clone: ReturnType<typeof vi.fn> };
};

describe("audio level meter stream", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("meters a clone of the recorded track, never a fresh default-device stream", async () => {
		vi.stubGlobal("MediaStream", FakeMediaStream);
		// The system default is the USB mic when capture opens it...
		let defaultDevice = "usb-mic";
		const getUserMedia = vi.fn(async () => ({
			getAudioTracks: () => [fakeTrack(defaultDevice)],
		}));
		const recording = await getUserMedia();
		const recordedTrack = recording.getAudioTracks()[0];

		// ...then moves to the built-in mic before the HUD meter opens.
		defaultDevice = "builtin-mic";
		getUserMedia.mockClear();
		const meter = (await openAudioLevelStream(
			{ track: recordedTrack, deviceId: undefined },
			{ getUserMedia },
		)) as unknown as FakeMediaStream;

		expect(getUserMedia).not.toHaveBeenCalled();
		expect(recordedTrack.clone).toHaveBeenCalledOnce();
		expect(meter.getTracks().map((track) => track.id)).toEqual(["usb-mic-clone"]);
	});

	it("opens the device, or the default, when there is no recorded track", async () => {
		const getUserMedia = vi.fn().mockResolvedValue({});
		await openAudioLevelStream({ deviceId: "usb-mic" }, { getUserMedia });
		await openAudioLevelStream({ track: null }, { getUserMedia });
		expect(getUserMedia.mock.calls).toEqual([
			[{ audio: { deviceId: { exact: "usb-mic" } }, video: false }],
			[{ audio: true, video: false }],
		]);
	});
});
