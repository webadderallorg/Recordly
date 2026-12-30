import { describe, expect, it } from "vitest";
import { isKnownOverlayWindowName } from "./overlayWindows";

describe("isKnownOverlayWindowName", () => {
	it("matches NVIDIA's overlay window titles", () => {
		expect(isKnownOverlayWindowName("NVIDIA GeForce Overlay")).toBe(true);
		expect(isKnownOverlayWindowName("  nvidia  geforce overlay dt ")).toBe(true);
		expect(isKnownOverlayWindowName("NVIDIA Overlay")).toBe(true);
	});
	it("leaves ordinary windows that mention NVIDIA alone", () => {
		expect(isKnownOverlayWindowName("NVIDIA App")).toBe(false);
		expect(isKnownOverlayWindowName("How to disable NVIDIA GeForce Overlay - Chrome")).toBe(
			false,
		);
		expect(isKnownOverlayWindowName("")).toBe(false);
		expect(isKnownOverlayWindowName(undefined)).toBe(false);
	});
});
