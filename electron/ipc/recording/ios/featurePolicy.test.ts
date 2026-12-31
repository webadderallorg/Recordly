import { expect, it } from "vitest";
import { isIOSCaptureEnabled } from "./featurePolicy";

const override = { RECORDLY_ENABLE_IOS_CAPTURE: "1" };
const beta = "2.1.0-beta.1";

it("offers USB capture on supported Macs in the packaged preview", () => {
	expect(isIOSCaptureEnabled("darwin", true, {}, beta, "14.0")).toBe(true);
	expect(isIOSCaptureEnabled("darwin", true, {}, beta, "26.1")).toBe(true);
	expect(isIOSCaptureEnabled("darwin", true, {}, beta, "13.6")).toBe(false);
	expect(isIOSCaptureEnabled("darwin", true, {}, beta, "")).toBe(false);
});

it("keeps the development override out of other packaged versions", () => {
	expect(isIOSCaptureEnabled("darwin", true, override, "2.1.0", "15")).toBe(false);
	expect(isIOSCaptureEnabled("darwin", true, override, "2.1.0-beta.2", "15")).toBe(false);
	expect(isIOSCaptureEnabled("darwin", false, {}, beta, "15")).toBe(false);
	expect(isIOSCaptureEnabled("darwin", false, override, beta, "15")).toBe(true);
});

it.each(["linux", "win32"])("keeps USB capture disabled on %s", (platform) => {
	expect(isIOSCaptureEnabled(platform, true, override, beta, "26")).toBe(false);
	expect(isIOSCaptureEnabled(platform, false, override, beta, "26")).toBe(false);
});
