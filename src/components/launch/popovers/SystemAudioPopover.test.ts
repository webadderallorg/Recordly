import { describe, expect, it } from "vitest";
import { getSystemAudioLevel } from "./SystemAudioPopover";

describe("system audio popover meter lookup", () => {
	it("distinguishes a silent device from an unavailable one", () => {
		expect(getSystemAudioLevel({ "speaker-1": 72 }, "speaker-1")).toBe(72);
		expect(getSystemAudioLevel({ "speaker-1": 0 }, "speaker-1")).toBe(0);
		expect(getSystemAudioLevel({ "speaker-1": 72 }, "speaker-2")).toBeUndefined();
	});
});
