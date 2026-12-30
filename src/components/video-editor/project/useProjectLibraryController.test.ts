import { afterEach, expect, it, vi } from "vitest";
import { useProjectLibraryController } from "./useProjectLibraryController";

vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useCallback: (callback: unknown) => callback,
}));
vi.mock("./useProjectLibraryReader", () => ({ useProjectLibraryReader: () => vi.fn() }));
vi.mock("../projectPersistence", () => ({ toFileUrl: vi.fn() }));
vi.mock("@/lib/projectThumbnailCanvas", () => ({
	captureProjectThumbnailCanvas: () => "thumbnail",
}));
const construct = vi.hoisted(() => vi.fn());
vi.mock("@/lib/exporter/frameRenderer", () => ({
	FrameRenderer: class {
		constructor(config: unknown) {
			construct(config);
		}
		initialize = vi.fn();
		renderFrame = vi.fn();
		getCanvas = vi.fn();
		destroy = vi.fn();
	},
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it.each([
	true,
	false,
])("renders library thumbnails with the project’s 3D zoom setting (%s)", async (zoom3DEnabled) => {
	const video = {
		onloadeddata: null as (() => void) | null,
		set src(_value: string) {
			queueMicrotask(() => this.onloadeddata?.());
		},
		removeAttribute: vi.fn(),
		load: vi.fn(),
	};
	vi.stubGlobal("document", { createElement: () => video });
	vi.stubGlobal("window", globalThis);
	vi.stubGlobal(
		"VideoFrame",
		class {
			close = vi.fn();
		},
	);
	const zoomRegions = [
		{
			id: "zoom",
			startMs: 0,
			endMs: 3000,
			depth: 2,
			mode: "manual",
			focus: { cx: 0.5, cy: 0.5 },
			move3d: { preset: "tilt-right" },
		},
	];
	const input = {
		project: {},
		appearance: { webcam: {}, zoom3DEnabled },
		timeline: {
			zoomRegions,
			clipRegions: [{ id: "clip", startMs: 1000, endMs: 3000, sourceStartMs: 0, speed: 1 }],
			speedRegions: [],
			cursorTelemetry: [],
		},
		videoPlaybackRef: {
			current: {
				video: { videoWidth: 1920, videoHeight: 1080, currentSrc: "source" },
				containerRef: { current: null },
			},
		},
		currentTime: 0,
		effectiveShowCursor: false,
	} as unknown as Parameters<typeof useProjectLibraryController>[0];

	const { captureProjectThumbnail } = useProjectLibraryController(input);
	await expect(captureProjectThumbnail()).resolves.toBe("thumbnail");
	expect(construct).toHaveBeenCalledWith(expect.objectContaining({ zoom3DEnabled, zoomRegions }));
});
