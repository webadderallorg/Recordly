import { expect, it } from "vitest";
import { serializeSrt, serializeVtt } from "./captionSidecars";

it("keeps multiline text in a single cue and escapes WebVTT markup", () => {
	const cues = [{ startMs: 0, endMs: 500, text: "first\r\n \r\nsecond\n\nA &amp; <b>" }];
	expect(serializeSrt(cues)).toBe("1\n00:00:00,000 --> 00:00:00,500\nfirst\nsecond\nA &amp; <b>");
	expect(serializeVtt(cues)).toBe(
		"WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nfirst\nsecond\nA &amp;amp; &lt;b&gt;",
	);
});
