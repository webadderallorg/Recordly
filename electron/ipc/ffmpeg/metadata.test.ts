import { expect, it } from "vitest";
import { parseNativeVideoMetadataProbeOutput } from "./metadata";

it("marks native reported FPS and preserves an unknown FPS as a decode fallback", () => {
	const header = "Duration: 00:00:33.732, start: 0.000000\n";
	const line = "Stream #0:0: Video: h264, yuv420p, 1920x1080, 16.327 fps";
	expect(parseNativeVideoMetadataProbeOutput(header + line)).toMatchObject({
		frameRate: 16.327,
		frameRateSource: "metadata",
		duration: 33.732,
	});
	expect(
		parseNativeVideoMetadataProbeOutput(header + line.replace(", 16.327 fps", "")),
	).toMatchObject({ frameRate: 60, frameRateSource: "fallback", duration: 33.732 });
});

it.each([
	["und", "und"],
	["Main Track", "English SDH"],
])("reads video (%s) and audio (%s) stream metadata past title and comment tags", (video, audio) => {
	const output = [
		"    title           : Video: a title that is not a stream",
		"    comment         : Audio: a comment that is not a stream",
		"  Duration: 00:00:01.00, start: 0.000000, bitrate: 182 kb/s",
		`  Stream #0:0[0x1](${video}): Video: h264 (High), yuv420p, 160x90 [SAR 1:1 DAR 16:9], 12 fps`,
		`  Stream #0:1[0x2](${audio}): Audio: aac (LC), 44100 Hz, mono, fltp`,
	].join("\n");

	expect(parseNativeVideoMetadataProbeOutput(output)).toMatchObject({
		width: 160,
		height: 90,
		duration: 1,
		frameRate: 12,
		hasAudio: true,
		audioCodec: "aac (LC)",
		audioSampleRate: 44100,
	});
	expect(
		parseNativeVideoMetadataProbeOutput(output.replace(/\n.*Stream.*Audio:.*/, "")),
	).toMatchObject({
		hasAudio: false,
	});
});
