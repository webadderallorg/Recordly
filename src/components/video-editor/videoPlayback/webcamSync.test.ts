import { describe, expect, it } from "vitest";
import {
	getWebcamMediaTargetTimeSeconds,
	getWebcamPreviewTargetTimeSeconds,
	isWebcamMediaSynchronized,
	isWebcamVisibleAtTime,
	shouldLoopWebcamSource,
	shouldSeekWebcamMedia,
	webcamReferenceSeconds,
} from "./webcamSync";

describe("getWebcamPreviewTargetTimeSeconds", () => {
	it("subtracts positive webcam offsets when the webcam started after the main capture", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 10,
				webcamDuration: 20,
				timeOffsetMs: 250,
			}),
		).toBe(9.75);
	});

	it("adds negative webcam offsets when the webcam started before the main capture", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 0.1,
				webcamDuration: 20,
				timeOffsetMs: -250,
			}),
		).toBe(0.35);
	});

	it("falls back to the unshifted time when the offset is invalid", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 3.5,
				webcamDuration: 20,
				timeOffsetMs: Number.NaN,
			}),
		).toBe(3.5);
	});

	it("clamps to the webcam duration", () => {
		expect(
			getWebcamPreviewTargetTimeSeconds({
				currentTime: 8.9,
				webcamDuration: 9,
				timeOffsetMs: -500,
			}),
		).toBe(9);
	});
});

describe("getWebcamMediaTargetTimeSeconds", () => {
	it("wraps an uploaded clip after its end and keeps the source offset", () => {
		const webcam = { webcamDuration: 4, timeOffsetMs: 250, loop: true };
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 0.1 })).toBe(0);
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 4.25 })).toBe(0);
		expect(getWebcamMediaTargetTimeSeconds({ ...webcam, currentTime: 9.25 })).toBe(1);
	});

	it("clamps positive offsets at zero when the main timeline is earlier than the webcam start", () => {
		expect(
			getWebcamMediaTargetTimeSeconds({
				currentTime: 0.1,
				webcamDuration: 20,
				timeOffsetMs: 250,
			}),
		).toBe(0);
	});
});

it("repeats older uploads while preserving timing for paired webcam recordings", () => {
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/downloads/camera.mp4")).toBe(true);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/downloads/demo.mp4")).toBe(true);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/clips/demo.webm")).toBe(false);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/clips/demo-webcam.webm")).toBe(false);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/relocated/demo-webcam.webm")).toBe(false);
	expect(shouldLoopWebcamSource("C:\\clips\\demo.mp4", "D:\\relocated\\demo-webcam.webm")).toBe(
		false,
	);
	expect(shouldLoopWebcamSource("/clips/demo.mp4", "/camera.mp4", 150)).toBe(false);
});

it("starts an upload at zero even if the first screen clip is trimmed", () => {
	expect(webcamReferenceSeconds(true, 6, 0)).toBe(0);
	expect(webcamReferenceSeconds(true, 10, 2)).toBe(2);
	expect(webcamReferenceSeconds(false, 6, 0)).toBe(6);
});

describe("shouldSeekWebcamMedia", () => {
	it("corrects even a one-frame lead when returning to zero", () => {
		const start = {
			desiredTime: 0,
			isPlaying: true,
			isSeeking: false,
			previousTimelineTime: 0.1,
			timelineTime: 0,
		};
		expect(shouldSeekWebcamMedia({ ...start, webcamCurrentTime: 1 / 60 })).toBe(true);
		expect(shouldSeekWebcamMedia({ ...start, webcamCurrentTime: 0 })).toBe(false);
	});
	it("does not issue another corrective seek while the webcam element is already seeking", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 10.5,
				isPlaying: true,
				isSeeking: true,
				previousTimelineTime: 10,
				timelineTime: 10.5,
				webcamCurrentTime: 9.8,
			}),
		).toBe(false);
	});

	it("seeks when playback drift grows beyond the active threshold", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 10.5,
				isPlaying: true,
				isSeeking: false,
				previousTimelineTime: 10,
				timelineTime: 10.5,
				webcamCurrentTime: 9.8,
			}),
		).toBe(true);
	});

	it("does not seek when the clamped media target is already correct", () => {
		expect(
			shouldSeekWebcamMedia({
				desiredTime: 1 / 60,
				isPlaying: false,
				isSeeking: false,
				previousTimelineTime: 0,
				timelineTime: 0,
				webcamCurrentTime: 1 / 60,
			}),
		).toBe(false);
	});
});

describe("isWebcamMediaSynchronized", () => {
	it("waits for current frame data and a completed seek", () => {
		expect(
			isWebcamMediaSynchronized({
				currentTime: 10,
				targetTime: 10,
				readyState: 1,
				isSeeking: false,
			}),
		).toBe(false);
		expect(
			isWebcamMediaSynchronized({
				currentTime: 10,
				targetTime: 10,
				readyState: 2,
				isSeeking: true,
			}),
		).toBe(false);
	});

	it("accepts a loaded webcam only when it is anchored to the timeline", () => {
		expect(
			isWebcamMediaSynchronized({
				currentTime: 9.95,
				targetTime: 10,
				readyState: 2,
				isSeeking: false,
			}),
		).toBe(true);
		expect(
			isWebcamMediaSynchronized({
				currentTime: 9.5,
				targetTime: 10,
				readyState: 2,
				isSeeking: false,
			}),
		).toBe(false);
	});
});

describe("imported webcam visibility", () => {
	it("ends on the selected frame when the playhead rounds up to the next millisecond", () => {
		expect(isWebcamVisibleAtTime({ hideAfterMs: 67 }, 0, 2000 / 30)).toBe(false);
	});
	it("hides screen-only spans and uses source-time boundaries", () => {
		const webcam = {
			visibleRanges: [
				{ startMs: 1200, endMs: 2000 },
				{ startMs: 4000, endMs: 5000 },
			],
		};
		expect(isWebcamVisibleAtTime({ ...webcam, hideAfterMs: 1500 }, 4500, 1499)).toBe(true);
		expect(isWebcamVisibleAtTime({ ...webcam, hideAfterMs: 1500 }, 1200, 1500)).toBe(false);
		expect(isWebcamVisibleAtTime(webcam, 1000, 0)).toBe(false);
		expect(isWebcamVisibleAtTime(webcam, 1200, 0)).toBe(true);
		expect(isWebcamVisibleAtTime(webcam, 2000, 0)).toBe(false);
		expect(isWebcamVisibleAtTime(webcam, 4500, 0)).toBe(true);
		expect(isWebcamVisibleAtTime({ visibleRanges: [] }, 0, 0)).toBe(false);
		expect(isWebcamVisibleAtTime({}, 0, 0)).toBe(true);
	});
});

it("keeps zero-offset iOS companions on the recording clock and still loops uploads", () => {
	const id = "ios-693cf380-a1a2-4958-9dda-7521452f755c";
	for (const file of ["source-video.mov", "recording.mov"]) {
		const take = `/clips/${id}/${file}`;
		for (const ext of ["webm", "mp4"]) {
			expect(shouldLoopWebcamSource(take, `/clips/${id}/${id}-recovered-webcam.${ext}`)).toBe(
				false,
			);
			expect(shouldLoopWebcamSource(take, `/clips/${id}/${id}-webcam.${ext}`)).toBe(false);
		}
		expect(shouldLoopWebcamSource(take, "/uploads/camera.webm")).toBe(true);
		expect(shouldLoopWebcamSource(take, `/uploads/${id}-webcam.webm`)).toBe(true);
	}
});
