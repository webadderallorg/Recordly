import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ZOOM_DEPTH, type ZoomDepth, type ZoomRegion } from "../types";
import { useZoomRegionCommands } from "./useZoomRegionCommands";

vi.mock("react", async (importOriginal) => ({
	...(await importOriginal<typeof import("react")>()),
	useCallback: (callback: unknown) => callback,
}));

function createCommands(defaultZoomDepth?: ZoomDepth) {
	let zooms: ZoomRegion[] = [];
	const commands = useZoomRegionCommands({
		setSelectedClipId: () => {},
		setZoomRegions: (value) => {
			zooms = typeof value === "function" ? value(zooms) : value;
		},
		selectedZoomId: null,
		setSelectedZoomId: () => {},
		setSelectedAnnotationId: () => {},
		setSelectedAudioId: () => {},
		setSelectedCaptionId: () => {},
		setActiveEffectSection: () => {},
		nextZoomIdRef: { current: 1 },
		defaultZoomDepth,
	});
	return { commands, zooms: () => zooms };
}

describe("new zoom level", () => {
	it("gives added, suggested and shortcut zooms the chosen default level", () => {
		const { commands, zooms } = createCommands(5);
		commands.handleZoomAdded({ start: 0, end: 1_000 });
		commands.handleZoomSuggested({ start: 2_000, end: 3_000 }, { cx: 0.5, cy: 0.5 });
		commands.handleZoomSuggested({ start: 4_000, end: 5_000 }, { cx: 0.5, cy: 0.5 }, "manual");
		expect(zooms().map((zoom) => zoom.depth)).toEqual([5, 5, 5]);
	});

	it("uses the built-in default when no level was chosen", () => {
		const { commands, zooms } = createCommands();
		commands.handleZoomAdded({ start: 0, end: 1_000 });
		expect(zooms()[0].depth).toBe(DEFAULT_ZOOM_DEPTH);
	});
});
