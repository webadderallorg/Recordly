import { expect, it, vi } from "vitest";
import { agentTimeline, inspectAgentTimeline } from "./agentTimeline";

function fixture() {
	const t = {
		clipRegions: [
			{ id: "first", startMs: 0, endMs: 1000, speed: 1, sourceStartMs: 4000 },
			{ id: "last", startMs: 1000, endMs: 2000, speed: 1 },
		],
		zoomRegions: [
			{
				id: "z",
				startMs: 100,
				endMs: 500,
				mode: "auto",
				focusSpace: "source",
				focus: { cx: 0.1, cy: 0.8 },
				depth: 2,
			},
		],
		audioRegions: [
			{
				id: "sound",
				startMs: 1000,
				endMs: 1600,
				sourceStartMs: 50,
				audioPath: "/private/recording.wav",
				matchClipSpeed: true,
				volume: 0.6,
			},
		],
		annotationRegions: [
			{
				id: "mask",
				startMs: 700,
				endMs: 1300,
				type: "blur",
				blurColor: "#000000",
				zIndex: 1,
			},
		],
		sourceAudioTrackSettingsByClip: { first: { mic: { volume: 0, normalize: false } } },
		setClipRegions: vi.fn(),
		setZoomRegions: vi.fn(),
		setAnnotationRegions: vi.fn(),
		setAudioRegions: vi.fn(),
		setSourceAudioTrackSettingsByClip: vi.fn(),
	};
	const motion = {
		webcam: { enabled: true, sourcePath: "/private/camera.mov" },
		setWebcam: vi.fn(),
	};
	const input = {
		t,
		motion,
		nextLayer: { current: 2 },
		addVideo: vi.fn().mockResolvedValue("new"),
		stillCurrent: () => true,
	} as unknown as Parameters<typeof agentTimeline>[0];
	return { input, t, motion };
}

it("duplicates the source trim, audio mix and masks but keeps the soundtrack independent", () => {
	const { input, t } = fixture();
	agentTimeline(input, { action: "timeline", op: "duplicate", id: "first" });
	const [original, copy, last] = t.setClipRegions.mock.calls[0][0];
	expect(copy).toMatchObject({ sourceStartMs: 4000, startMs: 1000, endMs: 2000 });
	expect(last).toMatchObject({ sourceStartMs: 1000, startMs: 2000, endMs: 3000 });
	expect(copy.id).not.toBe(original.id);
	expect(t.setAnnotationRegions.mock.calls[0][0]).toMatchObject([
		{ startMs: 700, endMs: 1000 },
		{ startMs: 1700, endMs: 2000, blurColor: "#000000" },
		{ startMs: 2000, endMs: 2300 },
	]);
	expect(t.setAudioRegions.mock.calls[0][0]).toMatchObject([{ startMs: 2000, endMs: 2600 }]);
	expect(t.setSourceAudioTrackSettingsByClip.mock.calls[0][0][copy.id]).toEqual(
		t.sourceAudioTrackSettingsByClip.first,
	);
});

it("keeps source focus, mode and actual timing when only changing zoom depth", () => {
	const { input, t } = fixture();
	agentTimeline(input, { action: "timeline", op: "edit_zoom", id: "z", depth: 5 });
	expect(t.setZoomRegions).toHaveBeenCalledWith([{ ...t.zoomRegions[0], depth: 5 }]);
	expect(
		agentTimeline(input, {
			action: "timeline",
			op: "add_zoom",
			depth: 2,
			startMs: 400,
			endMs: 900,
			focus: { cx: 0, cy: 0 },
		}),
	).toHaveProperty("error");
	expect(t.setZoomRegions).toHaveBeenCalledTimes(1);
});

it("preserves audio trims at zero volume and omits source paths in editor state", () => {
	const { input, t } = fixture();
	agentTimeline(input, { action: "timeline", op: "edit_audio", id: "sound", volume: 0 });
	expect(t.setAudioRegions.mock.calls[0][0]).toMatchObject([{ ...t.audioRegions[0], volume: 0 }]);
	expect(JSON.stringify(inspectAgentTimeline(input.t, input.motion))).not.toContain("/private");
});

it("rejects clipped redactions and stacks solid masks above other overlays", () => {
	const { input, t } = fixture();
	const edit = {
		action: "timeline",
		op: "redact",
		startMs: 500,
		endMs: 1500,
		x: 20,
		y: 40,
		width: 50,
		height: 30,
		color: "#000000",
	} as const;
	expect(agentTimeline(input, { ...edit, width: 99 })).toHaveProperty("error");
	agentTimeline(input, edit);
	expect(t.setAnnotationRegions).toHaveBeenCalledOnce();
	expect(t.setAnnotationRegions.mock.calls[0][0][1]).toMatchObject({
		type: "blur",
		blurColor: "#000000",
		zIndex: 2,
	});
	expect(input.nextLayer.current).toEqual(3);
});

it("passes the revision guard through the asynchronous library import", async () => {
	const { input } = fixture();
	expect(
		await agentTimeline(input, {
			action: "timeline",
			op: "insert_video",
			mediaPath: "clip.mov",
			index: 0,
		}),
	).toEqual({ applied: "insert_video", id: "new" });
	expect(input.addVideo).toHaveBeenCalledWith("clip.mov", 0, input.stillCurrent);
});

it("retimes effects with footage and only moves the soundtrack anchor on a speed change", () => {
	const { input, t } = fixture();
	vi.stubGlobal("document", { createElement: () => ({ playbackRate: 1 }) });
	try {
		agentTimeline(input, { action: "timeline", op: "speed", id: "first", speed: 2 });
		expect(t.setClipRegions.mock.calls[0][0]).toMatchObject([
			{ speed: 2, startMs: 0, endMs: 500, sourceStartMs: 4000 },
			{ speed: 1, startMs: 500, endMs: 1500, sourceStartMs: 1000 },
		]);
		expect(t.setZoomRegions.mock.calls[0][0]).toMatchObject([{ startMs: 50, endMs: 250 }]);
		expect(t.setAnnotationRegions.mock.calls[0][0]).toMatchObject([
			{ startMs: 350, endMs: 800 },
		]);
		expect(t.setAudioRegions.mock.calls[0][0]).toMatchObject([{ startMs: 500, endMs: 1100 }]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("keeps the existing webcam source when moving it and uses the requested shape", () => {
	const { input, motion } = fixture();
	agentTimeline(input, {
		action: "timeline",
		op: "webcam",
		enabled: true,
		position: { x: 0, y: 0.8 },
		size: 40,
		shape: "circle",
	});
	expect(motion.setWebcam.mock.calls[0][0]).toMatchObject({
		...motion.webcam,
		positionX: 0,
		positionY: 0.8,
		positionPreset: "custom",
		size: 40,
		shape: "circle",
	});
});
it("round-trips odd source lengths through a faster playback rate", () => {
	const { input, t } = fixture();
	t.clipRegions = [{ ...t.clipRegions[0], endMs: 1001 }];
	vi.stubGlobal("document", { createElement: () => ({ playbackRate: 1 }) });
	try {
		for (const speed of [2, 1]) {
			agentTimeline(input, { action: "timeline", op: "speed", id: "first", speed });
			t.clipRegions = t.setClipRegions.mock.calls.at(-1)?.[0];
			expect(t.clipRegions[0].endMs).toBe(speed === 2 ? 501 : 1001);
		}
	} finally {
		vi.unstubAllGlobals();
	}
});
