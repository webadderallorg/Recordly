import { expect, it } from "vitest";
import { spotlightPreviewResolution } from "./SpotlightMaskOverlay";

it("keeps the spotlight backing size stable through intermediate zoom frames", () => {
	const resolutions = new Set<number>();
	for (let frame = 0; frame <= 120; frame++) {
		const zoom = 1 + frame / 60;
		const resolution = spotlightPreviewResolution(960, 540, 1, zoom);
		expect(resolution).toBeGreaterThanOrEqual(zoom);
		resolutions.add(resolution);
	}
	expect(resolutions.size).toBeLessThanOrEqual(3);
});

it("caps the longest canvas edge for high-DPI and portrait previews", () => {
	expect(spotlightPreviewResolution(1080, 1920, 2, 4) * 1920).toBe(4096);
});
