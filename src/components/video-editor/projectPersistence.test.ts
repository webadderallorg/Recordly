import { afterEach, describe, expect, it, vi } from "vitest";
import { createAnnotation } from "./annotations/model";
import { CURSOR_MOTION_PRESETS, getMatchingCursorMotionPresetId } from "./cursorMotionPresets";
import {
	createEditorHistoryStack,
	type EditorHistorySnapshot,
	recordEditorHistorySnapshot,
	undoEditorHistoryStack,
} from "./editorHistory";
import { createProjectHistorySnapshot, persistEditorHistory } from "./editorHistoryPersistence";
import {
	createProjectData,
	getDefaultBorderRadiusPercent,
	legacyBorderRadiusPixelsToPercent,
	normalizeProjectEditor,
	normalizeSavedProjectEditor,
	resolveVideoUrl,
	validateProjectData,
} from "./projectPersistence";
import { ADVANCED_VERTICAL_PADDING_MAX, getClipSourceEndMs } from "./types";

afterEach(() => vi.unstubAllGlobals());

it("keeps plain saves compatible and protects multilingual projects from older readers", () => {
	expect(createProjectData("clip.mp4", {}).version).toBe(2);
	const data = createProjectData("clip.mp4", {
		autoCaptions: [
			{
				id: "a",
				startMs: 0,
				endMs: 100,
				text: "Hi",
				language: "original",
				alternates: [{ language: "fr", text: "Salut" }],
			},
		],
	});
	expect(data.version).toBe("3");
	expect(validateProjectData(data)).toBe(true);
	expect(validateProjectData({ ...data, version: 4 })).toBe(false);
	expect(
		normalizeSavedProjectEditor(data.editor, data.version).autoCaptions[0].alternates?.[0].text,
	).toBe("Salut");
});

it("protects the exact source endpoint even when only undo history references it", () => {
	const clip = { id: "a", startMs: 0, endMs: 501, speed: 2 };
	const plain = { clipRegions: [clip] };
	const exact = { clipRegions: [{ ...clip, sourceEndMs: 1001 }] };
	expect(createProjectData("clip.mp4", plain).version).toBe(2);
	const saved = createProjectData("clip.mp4", exact);
	expect(saved.version).toBe("3");
	const reopened = normalizeSavedProjectEditor(saved.editor, saved.version);
	expect(getClipSourceEndMs(reopened.clipRegions[0])).toBe(1001);
	const history = createEditorHistoryStack();
	recordEditorHistorySnapshot(history, createProjectHistorySnapshot(exact));
	recordEditorHistorySnapshot(history, createProjectHistorySnapshot({}));
	expect(createProjectData("clip.mp4", {}, null, persistEditorHistory(history)).version).toBe(
		"3",
	);
});

it.each([
	"individual",
	"grouped",
] as const)("preserves %s tracked masks across saves and protects masks kept only in undo history", (kind) => {
	const maskTrack = {
		offsetMs: 0,
		rate: 1,
		keys: [{ atMs: 0, dx: 0, dy: 0, width: 1, height: 1 }],
	};
	const mask = createAnnotation({
		id: "mask",
		type: "blur",
		...(kind === "individual"
			? { maskTrack }
			: {
					maskGroup: {
						offsetMs: 0,
						rate: 1,
						scanCrop: { x: 0.125, y: 0.25, width: 0.75, height: 0.5 },
						areas: [
							{
								startMs: 0,
								endMs: 1000,
								position: { x: 5, y: 10 },
								size: { width: 20, height: 15 },
								maskTrack,
							},
						],
					},
				}),
	});
	const editor = { annotationRegions: [mask] };
	const saved = createProjectData("clip.mp4", editor);
	expect(saved.version).toBe("4");
	expect(validateProjectData(saved)).toBe(true);
	expect(normalizeSavedProjectEditor(saved.editor, saved.version).annotationRegions).toEqual([
		mask,
	]);

	const history = createEditorHistoryStack();
	recordEditorHistorySnapshot(history, createProjectHistorySnapshot(editor));
	recordEditorHistorySnapshot(history, createProjectHistorySnapshot({}));
	expect(createProjectData("clip.mp4", {}, null, persistEditorHistory(history)).version).toBe(
		"4",
	);
});

describe("resolveVideoUrl", () => {
	it("does not send an already renderable URL through the local-path IPC", async () => {
		const getLocalMediaUrl = vi.fn();
		vi.stubGlobal("window", { electronAPI: { getLocalMediaUrl } });

		await expect(resolveVideoUrl("http://127.0.0.1:1234/video?path=test")).resolves.toBe(
			"http://127.0.0.1:1234/video?path=test",
		);
		expect(getLocalMediaUrl).not.toHaveBeenCalled();
	});

	it("normalizes a file URL before requesting a local media URL", async () => {
		const getLocalMediaUrl = vi.fn().mockResolvedValue({
			success: true,
			url: "http://127.0.0.1:1234/video?path=clip",
		});
		vi.stubGlobal("window", { electronAPI: { getLocalMediaUrl } });

		await resolveVideoUrl("file:///Users/demo/My%20Clip.mp4");
		expect(getLocalMediaUrl).toHaveBeenCalledWith("/Users/demo/My Clip.mp4");
	});
});

describe("normalizeProjectEditor", () => {
	it("preserves the webcam preview frame when reopening a project", () => {
		for (const previewFrame of ["standard", "soft-blur"] as const) {
			const editor = normalizeProjectEditor({ webcam: { previewFrame } as never });
			expect(
				normalizeProjectEditor(JSON.parse(JSON.stringify(editor))).webcam.previewFrame,
			).toBe(previewFrame);
		}
		expect(normalizeProjectEditor({}).webcam.previewFrame).toBe("soft-blur");
	});

	it("defaults the shadow to 50% while preserving saved intensity", () => {
		expect(normalizeProjectEditor({}).shadowIntensity).toBe(0.5);
		expect(normalizeProjectEditor({ shadowIntensity: 0 }).shadowIntensity).toBe(0);
		expect(normalizeProjectEditor({ shadowIntensity: 0.8 }).shadowIntensity).toBe(0.8);
	});

	it("defaults new projects to scaling the cursor with zoom and preserves saved zoom scaling", () => {
		expect(normalizeProjectEditor({}).cursorZoomScaling).toBe(1);
		expect(normalizeProjectEditor({ cursorZoomScaling: 0.5 }).cursorZoomScaling).toBe(0.5);
		expect(normalizeProjectEditor({ cursorZoomScaling: 1 }).cursorZoomScaling).toBe(1);
		expect(normalizeProjectEditor({ cursorZoomScaling: -2 }).cursorZoomScaling).toBe(0);
		expect(normalizeProjectEditor({ cursorZoomScaling: 9 }).cursorZoomScaling).toBe(1);
		expect(normalizeProjectEditor({ cursorZoomScaling: Number.NaN }).cursorZoomScaling).toBe(1);
		const editor = normalizeProjectEditor({ cursorZoomScaling: 0.25 });
		expect(normalizeProjectEditor(JSON.parse(JSON.stringify(editor))).cursorZoomScaling).toBe(
			0.25,
		);
	});

	it("defaults frame padding to 0% while preserving saved padding", () => {
		expect(normalizeProjectEditor({}).padding).toEqual({
			top: 0,
			bottom: 0,
			left: 0,
			right: 0,
			linked: true,
		});
		const saved = { top: 25, bottom: 25, left: 25, right: 25, linked: true };
		expect(normalizeProjectEditor({ padding: saved }).padding).toEqual(saved);
	});

	it("defaults new cameras to circle and resets legacy project radius to its shape default", () => {
		expect(normalizeProjectEditor({}).webcam.shape).toBe("circle");
		const legacy = normalizeProjectEditor({ webcam: { roundness: 100 } as never });
		expect(legacy.webcam).toMatchObject({
			shape: "squircle",
			roundness: 20,
			roundnessVersion: 1,
		});
		expect(normalizeProjectEditor(legacy).webcam.roundness).toBe(20);
		for (const shape of ["circle", "squircle", "rectangle"] as const) {
			const editor = normalizeProjectEditor({
				webcam: { shape, width: 50, height: 30, roundness: 100 } as never,
			});
			expect(normalizeProjectEditor(JSON.parse(JSON.stringify(editor))).webcam).toMatchObject(
				{
					shape,
					roundness: 20,
				},
			);
		}
	});

	it.each([
		"source",
		"viewport",
	] as const)("retains %s zoom coordinates when reopening a saved project", (focusSpace) => {
		const saved = {
			zoomRegions: [
				{
					id: "crop-zoom",
					startMs: 0,
					endMs: 4000,
					depth: 3,
					focus: { cx: 0.6, cy: 0.4 },
					mode: "manual",
					focusSpace,
				},
			],
		};
		const editor = normalizeProjectEditor(saved);
		expect(editor.zoomRegions[0].focusSpace).toBe(focusSpace);
		expect(normalizeProjectEditor(editor).zoomRegions[0]).toEqual(editor.zoomRegions[0]);
	});

	it("ignores retired temporal blur fields when opening an older project", () => {
		const savedEditor = {
			zoomMotionBlur: 0.6,
			zoomTemporalMotionBlur: 0.35,
			zoomMotionBlurSampleCount: 13,
			zoomMotionBlurShutterFraction: 0.94,
		};
		const normalized = normalizeProjectEditor(savedEditor);
		expect(normalized.zoomMotionBlur).toBe(0.6);
		for (const field of [
			"zoomTemporalMotionBlur",
			"zoomMotionBlurSampleCount",
			"zoomMotionBlurShutterFraction",
		]) {
			expect(normalized).not.toHaveProperty(field);
		}
	});
	it("defaults to 4% on macOS, 1% on Windows and square corners on Linux", () => {
		expect(getDefaultBorderRadiusPercent("MacIntel")).toBe(4);
		expect(getDefaultBorderRadiusPercent("Win32")).toBe(1);
		expect(getDefaultBorderRadiusPercent("Linux x86_64")).toBe(0);
	});

	it("clamps radius percentages", () => {
		expect(normalizeProjectEditor({ borderRadius: 75 }).borderRadius).toBe(50);
	});

	it("keeps the saved Windows radius rules when the new-project default is rounded", () => {
		vi.stubGlobal("navigator", { platform: "Win32" });
		expect(normalizeSavedProjectEditor({}, 1).borderRadius).toBe(0);
		expect(normalizeSavedProjectEditor({}, 2).borderRadius).toBe(0);
		expect(normalizeSavedProjectEditor({ borderRadius: 54 }, 1).borderRadius).toBe(5);
		expect(normalizeSavedProjectEditor({ borderRadius: 7 }, 2).borderRadius).toBe(7);
		expect(normalizeProjectEditor({}).borderRadius).toBe(1);
	});

	it("keeps the cursor growing with zoom in saved projects without zoom scaling", () => {
		expect(normalizeSavedProjectEditor({}, 1).cursorZoomScaling).toBe(1);
		expect(normalizeSavedProjectEditor({}, 2).cursorZoomScaling).toBe(1);
		expect(normalizeSavedProjectEditor({ cursorZoomScaling: 0 }, 2).cursorZoomScaling).toBe(0);
		expect(normalizeSavedProjectEditor({ cursorZoomScaling: 0.4 }, 2).cursorZoomScaling).toBe(
			0.4,
		);
	});

	it("converts legacy 1080p-relative radius pixels to percentages", () => {
		expect(legacyBorderRadiusPixelsToPercent(54)).toBe(5);
	});

	it("preserves the extended advanced vertical padding range", () => {
		const editor = normalizeProjectEditor({
			padding: {
				top: 240,
				bottom: ADVANCED_VERTICAL_PADDING_MAX,
				left: 22,
				right: 22,
				linked: false,
			},
		});

		expect(editor.padding).toMatchObject({
			top: 240,
			bottom: ADVANCED_VERTICAL_PADDING_MAX,
			left: 22,
			right: 22,
			linked: false,
		});
	});

	it("keeps linked padding clamped to the original range", () => {
		const editor = normalizeProjectEditor({
			padding: {
				top: ADVANCED_VERTICAL_PADDING_MAX,
				bottom: ADVANCED_VERTICAL_PADDING_MAX,
				left: ADVANCED_VERTICAL_PADDING_MAX,
				right: ADVANCED_VERTICAL_PADDING_MAX,
				linked: true,
			},
		});

		expect(editor.padding).toMatchObject({
			top: 100,
			bottom: 100,
			left: 100,
			right: 100,
			linked: true,
		});
	});

	it("keeps legacy webcam dimensions while dropping a pixel radius", () => {
		const editor = normalizeProjectEditor({
			webcam: {
				cornerRadius: 90,
				size: 80,
			} as never,
		});

		expect(editor.webcam.width).toBe(80);
		expect(editor.webcam.height).toBe(80);
		expect(editor.webcam.roundness).toBe(20);
		expect(editor.webcam).not.toHaveProperty("cornerRadius");
	});
});

describe("loaded clip sequence migration", () => {
	const saved = {
		clipRegions: [
			{ id: "a", startMs: 0, endMs: 2000, speed: 1 },
			{ id: "b", startMs: 3000, endMs: 6000, sourceStartMs: 5000, speed: 1 },
		],
		zoomRegions: [{ id: "zoom", startMs: 3500, endMs: 4500, depth: 2 }] as never,
		annotationRegions: [
			{ id: "annotation", startMs: 3500, endMs: 4500, content: "Keep", type: "text" },
		] as never,
		audioRegions: [
			{ id: "music", startMs: 3500, endMs: 7500, audioPath: "/music.wav", volume: 0.7 },
		],
		autoCaptions: [{ id: "cue", startMs: 5500, endMs: 6000, text: "Source timed" }],
		sourceAudioTrackSettingsByClip: { b: { system: { volume: 0.4, muted: false } } } as never,
	};
	it("migrates clips and connected tracks before they become editor state", () => {
		const editor = normalizeProjectEditor(saved);
		expect(editor.clipRegions[1]).toMatchObject({
			id: "b",
			startMs: 2000,
			endMs: 5000,
			sourceStartMs: 5000,
		});
		expect(editor.zoomRegions[0]).toMatchObject({ startMs: 2500, endMs: 3500 });
		expect(editor.annotationRegions[0]).toMatchObject({ startMs: 2500, endMs: 3500 });
		expect(editor.audioRegions[0]).toMatchObject({ startMs: 2500, endMs: 6500 });
		expect(editor.autoCaptions).toEqual(saved.autoCaptions);
		expect(editor.sourceAudioTrackSettingsByClip).toEqual(saved.sourceAudioTrackSettingsByClip);
		expect(normalizeProjectEditor(editor)).toMatchObject({
			clipRegions: editor.clipRegions,
			zoomRegions: editor.zoomRegions,
			annotationRegions: editor.annotationRegions,
			audioRegions: editor.audioRegions,
			autoCaptions: editor.autoCaptions,
		});
	});
	it("starts history at migrated footage, with only real edits to undo", () => {
		const editor = normalizeProjectEditor(saved);
		const snapshot = (
			value: ReturnType<typeof normalizeProjectEditor>,
		): EditorHistorySnapshot => ({
			clipRegions: value.clipRegions,
			zoomRegions: value.zoomRegions,
			annotationRegions: value.annotationRegions,
			audioRegions: value.audioRegions,
			speedRegions: value.speedRegions,
			autoCaptions: value.autoCaptions,
			sourceAudioTrackSettingsByClip: value.sourceAudioTrackSettingsByClip ?? {},
			defaultSourceAudioTrackSettings: value.defaultSourceAudioTrackSettings ?? {},
			selectedZoomId: null,
			selectedClipId: null,
			selectedAnnotationId: null,
			selectedAudioId: null,
		});
		const initial = snapshot(editor);
		const history = createEditorHistoryStack();
		expect(recordEditorHistorySnapshot(history, initial)).toBe("initialized");
		expect(recordEditorHistorySnapshot(history, snapshot(normalizeProjectEditor(editor)))).toBe(
			"unchanged",
		);
		expect(history.past).toEqual([]);
		const edited = { ...initial, clipRegions: [editor.clipRegions[0]] };
		expect(recordEditorHistorySnapshot(history, edited)).toBe("recorded");
		expect(undoEditorHistoryStack(history, edited)?.clipRegions).toEqual(editor.clipRegions);
		expect(history.past).toEqual([]);
	});
	it("preserves an explicit empty timeline and independent audio", () => {
		const editor = normalizeProjectEditor({ ...saved, clipRegions: [] });
		expect(editor.clipRegions).toEqual([]);
		expect(editor.audioRegions[0]).toMatchObject({ startMs: 3500, endMs: 7500 });
	});
});

it("reopens persisted local media URLs using the current server port", async () => {
	const getLocalMediaUrl = vi.fn().mockResolvedValue({
		success: true,
		url: "http://127.0.0.1:9999/video?path=%2Ftmp%2Fclip.mp4",
	});
	vi.stubGlobal("window", { electronAPI: { getLocalMediaUrl } });
	await expect(
		resolveVideoUrl("http://127.0.0.1:1234/video?path=%2Ftmp%2Fclip.mp4"),
	).resolves.toContain(":9999/");
	expect(getLocalMediaUrl).toHaveBeenCalledWith("/tmp/clip.mp4");
});

describe("annotations across the canvas and imported webcam ranges", () => {
	it("reopens previously frosted masks as the original blur without changing geometry or strength", () => {
		const editor = normalizeProjectEditor({
			annotationRegions: [
				{
					id: "frost",
					type: "blur",
					startMs: 0,
					endMs: 1000,
					blurMode: "frosted",
					blurIntensity: 47,
				},
				{ id: "legacy", type: "blur", startMs: 0, endMs: 1000, blurIntensity: 12 },
			] as never,
		});
		const reopened = normalizeProjectEditor(JSON.parse(JSON.stringify(editor)));
		expect(reopened.annotationRegions[0]).toMatchObject({
			blurIntensity: 47,
		});
		expect(reopened.annotationRegions[0]).not.toHaveProperty("blurMode");
		expect(reopened.annotationRegions[1].blurIntensity).toBe(12);
	});
	it("keeps pixelated masks pixelated when a project is reopened", () => {
		const editor = normalizeProjectEditor({
			annotationRegions: [
				{
					id: "pixels",
					type: "blur",
					startMs: 0,
					endMs: 1000,
					blurMode: "pixelate",
					blurIntensity: 30,
				},
			] as never,
		});
		const reopened = normalizeProjectEditor(JSON.parse(JSON.stringify(editor)));
		expect(reopened.annotationRegions[0]).toMatchObject({
			blurMode: "pixelate",
			blurIntensity: 30,
		});
	});
	it("preserves annotations outside the recording rectangle and webcam visibility when a project is reopened", () => {
		const editor = normalizeProjectEditor({
			annotationRegions: [
				{
					id: "outside",
					startMs: 0,
					endMs: 1000,
					type: "text",
					position: { x: -12, y: 110 },
					size: { width: 140, height: 20 },
				},
			] as never,
			webcam: {
				sourcePath: "/sequence-webcam.mp4",
				hideAfterMs: 1750,
				visibleRanges: [{ startMs: 1200, endMs: 2000 }],
			} as never,
		});
		expect(editor.annotationRegions[0].position).toEqual({ x: -12, y: 110 });
		expect(editor.annotationRegions[0].size.width).toBe(140);
		expect(normalizeProjectEditor(editor).annotationRegions).toEqual(editor.annotationRegions);
		expect(normalizeProjectEditor(editor).webcam.hideAfterMs).toBe(1750);
		expect(normalizeProjectEditor(editor).webcam.visibleRanges).toEqual([
			{ startMs: 1200, endMs: 2000 },
		]);
	});
});

it("discards inverted saved source bounds while preserving the in-point", () => {
	const editor = normalizeProjectEditor({
		clipRegions: [
			{
				id: "clip",
				startMs: 0,
				endMs: 1000,
				sourceStartMs: 5000,
				sourceMinMs: 6000,
				sourceMaxMs: 4000,
				speed: 0,
			},
		],
	});
	expect(editor.clipRegions[0]).toMatchObject({ sourceStartMs: 5000, speed: 1 });
	expect(editor.clipRegions[0].sourceMinMs).toBeUndefined();
	expect(editor.clipRegions[0].sourceMaxMs).toBeUndefined();
});

it("keeps independently timed effects when saved clips only need array sorting", () => {
	const editor = normalizeProjectEditor({
		clipRegions: [
			{ id: "later", startMs: 1000, endMs: 2000, speed: 1 },
			{ id: "first", startMs: 0, endMs: 1000, speed: 1 },
		],
		annotationRegions: [
			{ id: "after-footage", type: "text", content: "Keep", startMs: 2500, endMs: 2800 },
		] as never,
		zoomRegions: [{ id: "late-zoom", startMs: 2500, endMs: 2800, depth: 2 }] as never,
	});
	expect(editor.clipRegions.map(({ id }) => id)).toEqual(["first", "later"]);
	expect(editor.annotationRegions).toHaveLength(1);
	expect(editor.annotationRegions[0]).toMatchObject({
		id: "after-footage",
		startMs: 2500,
		endMs: 2800,
	});
	expect(editor.zoomRegions[0]).toMatchObject({ id: "late-zoom", startMs: 2500, endMs: 2800 });
	expect(normalizeProjectEditor(editor).annotationRegions).toEqual(editor.annotationRegions);
});

it("discards saved source audio overrides for absent clips before IDs can be reused", () => {
	const kept = { mic: { volume: 0.4, normalize: true } };
	const stale = { mic: { volume: 0, normalize: true } };
	const editor = normalizeProjectEditor({
		clipRegions: [{ id: "clip-1", startMs: 0, endMs: 2000, speed: 1 }],
		sourceAudioTrackSettingsByClip: { "clip-1": kept, "clip-2": stale },
	});
	expect(editor.sourceAudioTrackSettingsByClip).toEqual({ "clip-1": kept });
	expect(
		normalizeProjectEditor({
			clipRegions: [],
			sourceAudioTrackSettingsByClip: { "clip-1": stale },
		}).sourceAudioTrackSettingsByClip,
	).toEqual({});
});

it("ignores legacy export preferences when opening and resaving a project", async () => {
	const { createProjectData } = await import("./projectPersistence");
	const legacyEditor = {
		wallpaper: "#112233",
		exportQuality: "high",
		exportFormat: "gif",
		mp4FrameRate: 60,
		publishDestination: "local",
		whisperModelPath: "/machine/model.bin",
	};
	const loaded = normalizeProjectEditor(legacyEditor);
	expect(loaded.wallpaper).toBe("#112233");
	for (const key of [
		"exportQuality",
		"exportFormat",
		"mp4FrameRate",
		"publishDestination",
		"whisperModelPath",
	]) {
		expect(loaded).not.toHaveProperty(key);
		expect(createProjectData("/clip.mp4", legacyEditor).editor).not.toHaveProperty(key);
	}
	expect(legacyEditor.exportQuality).toBe("high");
});

describe("legacy motion preset compatibility", () => {
	it.each([
		"focused",
		"smooth",
	] as const)("preserves disabled click bounce and %s zoom timing", (id) => {
		const preset = CURSOR_MOTION_PRESETS[id];
		const result = normalizeProjectEditor({ ...preset, cursorClickBounce: 0 });
		expect(result.cursorClickBounce).toBe(0);
		expect(result.zoomInDurationMs).toBe(preset.zoomInDurationMs);
		expect(result.zoomOutDurationMs).toBe(preset.zoomOutDurationMs);
	});
	it.each([
		"focused",
		"smooth",
	] as const)("keeps timed pointer paths on reload with %s zoom", (id) => {
		const preset = CURSOR_MOTION_PRESETS[id];
		const saved = normalizeProjectEditor({
			...preset,
			cursorSmoothing: 0,
			cursorClickBounce: 0,
		});
		const reopened = normalizeProjectEditor(saved);
		expect(reopened.cursorSmoothing).toBe(0);
		expect(reopened.cursorClickBounce).toBe(0);
		expect(reopened.zoomInDurationMs).toBe(preset.zoomInDurationMs);
	});
	const legacySmooth = {
		zoomInDurationMs: 1522.575,
		zoomOutDurationMs: 1015.05,
		cursorSize: 2.5,
		cursorSmoothing: 0.67,
		cursorSpringStiffnessMultiplier: 0.92,
		cursorSpringDampingMultiplier: 1.36,
		cursorSpringMassMultiplier: 1.29,
		cursorClickBounce: 2,
		cursorClickBounceDuration: 350,
	};

	for (const id of ["focused", "smooth"] as const) {
		it.each([2, 2.5])(`keeps the ${id} preset saved with %s× strength`, (cursorClickBounce) => {
			const saved = { ...CURSOR_MOTION_PRESETS[id], cursorClickBounce };
			expect(getMatchingCursorMotionPresetId(saved)).toBe(id);
			const result = normalizeProjectEditor(saved);
			expect(getMatchingCursorMotionPresetId(result)).toBe(id);
			expect(result.cursorClickBounce).toBe(1.5);
		});
	}

	it("loads a published Smooth tuple as Cinematic rather than Focused", () => {
		expect(getMatchingCursorMotionPresetId(legacySmooth)).toBe("smooth");
		const result = normalizeProjectEditor(legacySmooth);
		const cinematic = CURSOR_MOTION_PRESETS.smooth;
		expect(result.zoomInDurationMs).toBe(cinematic.zoomInDurationMs);
		expect(result.zoomOutDurationMs).toBe(cinematic.zoomOutDurationMs);
		expect(result.cursorSpringStiffnessMultiplier).toBe(
			cinematic.cursorSpringStiffnessMultiplier,
		);
		expect(result.cursorSpringDampingMultiplier).toBe(cinematic.cursorSpringDampingMultiplier);
		expect(getMatchingCursorMotionPresetId(normalizeProjectEditor(result))).toBe("smooth");
	});

	it("does not mistake a custom tuple for the legacy preset or change new-project defaults", () => {
		expect(
			getMatchingCursorMotionPresetId({
				...legacySmooth,
				cursorSpringDampingMultiplier: 1.361,
			}),
		).toBeNull();
		const focused = CURSOR_MOTION_PRESETS.focused;
		expect(normalizeProjectEditor({})).toMatchObject({
			cursorClickBounce: 1.5,
			zoomInDurationMs: focused.zoomInDurationMs,
			zoomOutDurationMs: focused.zoomOutDurationMs,
			cursorSpringStiffnessMultiplier: focused.cursorSpringStiffnessMultiplier,
			cursorSpringDampingMultiplier: focused.cursorSpringDampingMultiplier,
		});
	});

	it("keeps valid clip freeze frames and drops malformed or duplicate ones", () => {
		const editor = normalizeProjectEditor({
			clipRegions: [
				{
					id: "clip-1",
					startMs: 0,
					endMs: 50_000,
					speed: 1,
					freezeFrames: [
						{ id: "freeze-2", offsetMs: 8_000.4, durationMs: 60_000 },
						{ id: "freeze-1", offsetMs: 4_000, durationMs: 2_000 },
						{ id: "freeze-1", offsetMs: 5_000, durationMs: 1_000 },
						{ id: "freeze-3", offsetMs: -5, durationMs: 1_000 },
						{ id: "freeze-4", offsetMs: 4_000, durationMs: 1_000 },
						{ id: 7, offsetMs: 1_000, durationMs: 1_000 },
					],
				},
			] as never,
		});

		expect(editor.clipRegions[0].freezeFrames).toEqual([
			{ id: "freeze-1", offsetMs: 4_000, durationMs: 2_000 },
			{ id: "freeze-2", offsetMs: 8_000, durationMs: 30_000 },
		]);
	});

	it("preserves moving footage and repacks following clips after dropping a hold", () => {
		const editor = normalizeProjectEditor({
			clipRegions: [
				{
					id: "first",
					startMs: 0,
					endMs: 5000,
					speed: 1,
					freezeFrames: [
						{ id: "a", offsetMs: 100, durationMs: 100 },
						{ id: "b", offsetMs: 4900, durationMs: 100 },
					],
				},
				{ id: "second", startMs: 5000, endMs: 6000, speed: 1 },
			],
		});
		const [first, second] = editor.clipRegions;
		expect(getClipSourceEndMs(first)).toBe(4800);
		expect(first.endMs).toBe(4900);
		expect(first.freezeFrames).toHaveLength(1);
		expect(second).toMatchObject({ startMs: 4900, endMs: 5900, sourceStartMs: 5000 });
		expect(normalizeProjectEditor(editor).clipRegions).toEqual(editor.clipRegions);
	});

	it("preserves the exact source trim when deduplicating or clamping holds", () => {
		for (const durationMs of [50, 100, 35_000]) {
			const [clip] = normalizeProjectEditor({
				clipRegions: [
					{
						id: "retimed",
						startMs: 0,
						endMs: 500 + durationMs + 100,
						speed: 2,
						sourceStartMs: 1000,
						sourceEndMs: 1999,
						freezeFrames: [
							{ id: "kept", offsetMs: 999, durationMs },
							{ id: "duplicate", offsetMs: 999.2, durationMs: 100 },
						],
					},
				],
			}).clipRegions;
			expect(getClipSourceEndMs(clip)).toBe(1999);
			expect(clip.freezeFrames).toHaveLength(1);
			expect(clip.endMs).toBe(500 + Math.min(30_000, Math.max(100, durationMs)));
		}
	});

	it("drops freeze frames that no longer fit inside their clip", () => {
		const editor = normalizeProjectEditor({
			clipRegions: [
				{
					id: "clip-1",
					startMs: 0,
					endMs: 3_000,
					speed: 1,
					freezeFrames: [{ id: "freeze-1", offsetMs: 2_500, durationMs: 2_000 }],
				},
			],
		});

		expect(editor.clipRegions[0]).toEqual({
			id: "clip-1",
			startMs: 0,
			endMs: 1_000,
			speed: 1,
			muted: false,
			showSourceAudio: false,
		});
	});
});
