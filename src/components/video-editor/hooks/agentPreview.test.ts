import { afterEach, expect, it, vi } from "vitest";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";
import { renderAgentPreview } from "./agentPreview";
import { reviewBounds, reviewTimeline } from "./agentPreviewReview";

const render = vi.fn(),
	destroy = vi.fn(),
	close = vi.fn();
vi.mock("@/lib/assetPath", () => ({ getRenderableVideoUrl: async () => "blob:demo" }));
vi.mock("@/lib/exporter/modernFrameRenderer", () => ({
	FrameRenderer: class {
		initialize = vi.fn();
		renderFrame = render;
		getCanvas = () => ({});
		motion = { animationState: { appliedScale: 1.25 } };
		destroy = destroy;
	},
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});
function setup() {
	class Video extends EventTarget {
		time = 0;
		duration = 15;
		get currentTime() {
			return this.time;
		}
		set currentTime(value) {
			this.time = value;
			this.dispatchEvent(new Event("seeked"));
		}
		set src(_url) {
			this.dispatchEvent(new Event("loadeddata"));
		}
		removeAttribute() {}
		load() {}
	}
	const ctx = { drawImage: vi.fn(), fillText: vi.fn() };
	vi.stubGlobal("document", {
		createElement: (tag: string) =>
			tag === "video"
				? new Video()
				: { getContext: () => ctx, toDataURL: () => "data:image/jpeg;base64,/9j/test" },
	});
	vi.stubGlobal(
		"VideoFrame",
		class {
			close = close;
		},
	);
	const input = {
		videoPath: "demo",
		videoPlaybackRef: { current: { video: { currentTime: 9 } } },
		timeline: {
			clipRegions: [
				{ id: "first", startMs: 0, endMs: 1000, sourceStartMs: 2000, speed: 2 },
				{ id: "second", startMs: 1500, endMs: 3000, sourceStartMs: 9000, speed: 1 },
			],
		},
		appearance: { webcam: {} },
		dimensions: { canvasDimensions: { width: 1920, height: 1080 } },
	} as unknown as Parameters<typeof renderAgentPreview>[0];
	return { input, ctx };
}

it("maps cuts, gaps and speed to source time while rendering effects at edited time", async () => {
	const { input } = setup();
	const result = await renderAgentPreview(
		input,
		{ kind: "preview", revision: "r", mode: "frames", timesMs: [400, 1200, 1500] },
		() => true,
	);
	expect(result).toMatchObject({
		images: ["/9j/test", "/9j/test", "/9j/test"],
		durationMs: 3000,
	});
	expect(render.mock.calls.map((c) => [c[1], c[4]])).toEqual([
		[2800000, 400000],
		[4000000, 1200000],
		[9000000, 1500000],
	]);
	expect(render.mock.calls[1][0]).toBeNull();
	expect(input.videoPlaybackRef.current?.video?.currentTime).toBe(9);
	expect(close).toHaveBeenCalledTimes(2);
	expect(destroy).toHaveBeenCalledOnce();
});
it("labels one contact sheet and rejects changes while rendering", async () => {
	const { input, ctx } = setup();
	const command = { kind: "preview", revision: "r", mode: "sheet", count: 2 } as const;
	await expect(renderAgentPreview(input, command, () => true)).resolves.toMatchObject({
		timesMs: [750, 2250],
		images: ["/9j/test"],
	});
	expect(ctx.fillText.mock.calls.map((c) => c[0])).toEqual(["750 ms", "2250 ms"]);
	let current = true;
	render.mockImplementationOnce(() => {
		current = false;
	});
	await expect(renderAgentPreview(input, command, () => current)).resolves.toMatchObject({
		error: expect.any(String),
	});
	expect(destroy).toHaveBeenCalledTimes(2);
});
it("rejects invalid timestamps and releases video resources after a render failure", async () => {
	const { input } = setup();
	const request = { kind: "preview", revision: "r", mode: "frames", timesMs: [3000] } as const;
	await expect(
		renderAgentPreview(input, { ...request, timesMs: [3000] }, () => true),
	).resolves.toHaveProperty("error");
	expect(render).not.toHaveBeenCalled();
	render.mockRejectedValueOnce(new Error("path not disclosed"));
	await expect(
		renderAgentPreview(input, { ...request, timesMs: [500] }, () => true),
	).resolves.toHaveProperty("error", expect.not.stringContaining("path not disclosed"));
	expect(close).toHaveBeenCalledOnce();
	expect(destroy).toHaveBeenCalledOnce();
});
it("checks auto zoom against the editor's delayed click timing while leaving manual zooms alone", () => {
	const cursorTelemetry = [
		{ cx: 0.45, cy: 0.55, timeMs: 3000, interactionType: "click" as const },
	];
	const [suggestion] = buildInteractionZoomSuggestions({
		totalMs: 8000,
		cursorTelemetry,
	}).suggestions;
	const range = { startMs: 0, endMs: 8000, count: 6 };
	const scene = {
		cursorTelemetry,
		clipRegions: [],
		annotationRegions: [],
		zoomRegions: [{ id: "z", mode: "auto", startMs: suggestion.start, endMs: suggestion.end }],
	} as unknown as Parameters<typeof reviewTimeline>[0];
	const review = () => reviewTimeline(scene, 8000, range).findings.map((f) => f.issue);
	expect(review()).not.toContain("early_auto_zoom_boundary");
	scene.zoomRegions[0].startMs -= 500;
	scene.zoomRegions[0].endMs -= 500;
	expect(review()).toContain("early_auto_zoom_boundary");
	scene.zoomRegions[0].mode = "manual";
	expect(review()).not.toContain("early_auto_zoom_boundary");
});
it("ignores hidden zooms when reviewing portrait follow", () => {
	const scene = {
		portraitMouseFollow: true,
		cursorTelemetry: [],
		clipRegions: [],
		annotationRegions: [{ startMs: 100, endMs: 400 }],
		zoomRegions: [
			{ id: "a", mode: "manual", startMs: 1000, endMs: 1400 },
			{ id: "b", mode: "manual", startMs: 1200, endMs: 1500 },
		],
	} as unknown as Parameters<typeof reviewTimeline>[0];
	const range = { startMs: 0, endMs: 8000, count: 5 };
	const review = reviewTimeline(scene, 8000, range);
	expect(review).toEqual(reviewTimeline({ ...scene, zoomRegions: [] }, 8000, range));
	expect(review).toMatchObject({ findings: [], zoomCount: 0, overlayCount: 1 });
	expect(review.timesMs).toContain(250);
});

it("reports overlay clipping and occlusion in rendered coordinates and draw order", () => {
	const boxes = [
		{ id: "text", x: 0, y: 0, width: 100, height: 50 },
		{ id: "image", x: 50, y: 0, width: 100, height: 50 },
	];
	expect(reviewBounds(boxes, 100, 100, 300)).toEqual([
		{ issue: "possible_occlusion", timeMs: 300, id: "text", by: "image", coveredPercent: 50 },
		{ issue: "clipped_overlay", timeMs: 300, id: "image", visiblePercent: 50 },
	]);
});
it("accepts reserved boundaries and detects overlaps with earlier long zooms", () => {
	const scene = {
		cursorTelemetry: [{ cx: 0.4, cy: 0.5, timeMs: 1000, interactionType: "click" }],
		clipRegions: [],
		annotationRegions: [],
		zoomRegions: [{ id: "manual", startMs: 2000, endMs: 6000, mode: "manual" }],
	} as unknown as Parameters<typeof reviewTimeline>[0];
	const {
		suggestions: [auto],
	} = buildInteractionZoomSuggestions({
		cursorTelemetry: scene.cursorTelemetry,
		totalMs: 8000,
		reservedSpans: [{ start: 2000, end: 6000 }],
	});
	const manual = scene.zoomRegions[0];
	scene.zoomRegions.push({
		...manual,
		id: "auto",
		mode: "auto",
		startMs: auto.start,
		endMs: auto.end,
	});
	const check = () => reviewTimeline(scene, 8000, { startMs: 0, endMs: 8000, count: 5 }).findings;
	expect(check().map((f) => f.issue)).not.toContain("early_auto_zoom_boundary");
	scene.zoomRegions.push(
		{ ...manual, id: "b", startMs: 2500, endMs: 3100 },
		{ ...manual, id: "c", startMs: 3300, endMs: 4000 },
	);
	expect(check()).toContainEqual(
		expect.objectContaining({ id: "c", previous: "manual", issue: "overlapping_zooms" }),
	);
});
