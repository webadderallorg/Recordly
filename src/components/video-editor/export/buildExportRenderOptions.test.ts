import { expect, it } from "vitest";
import { getAspectRatioValue } from "@/utils/aspectRatioUtils";
import { buildExportRenderOptions } from "./buildExportRenderOptions";

it("uses the selected aspect ratio when the preview rounds to a square", () => {
	const input = {
		appearance: { webcam: {} },
		timeline: { annotationRegions: [] },
		effectiveCursorTelemetry: [{ timeMs: 0, cx: 0.5, cy: 0.5 }],
		previewWidth: 300,
		previewHeight: 300,
	} as Parameters<typeof buildExportRenderOptions>[0];
	expect(
		buildExportRenderOptions({
			...input,
			previewAspectRatioValue: getAspectRatioValue("999:1000"),
		}).portraitMouseFollow,
	).toBe(true);
	expect(
		buildExportRenderOptions({
			...input,
			previewAspectRatioValue: getAspectRatioValue("1:1"),
		}).portraitMouseFollow,
	).toBe(false);
});
