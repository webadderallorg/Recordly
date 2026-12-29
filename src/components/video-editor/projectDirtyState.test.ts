import { describe, expect, it } from "vitest";

import { hasUnsavedProjectChanges } from "./projectDirtyState";
import type { EditorProjectData } from "./projectPersistence";

function createProjectData(overrides: Partial<EditorProjectData> = {}): EditorProjectData {
	return {
		version: 1,
		projectId: "project-1",
		videoPath: "file:///recording.mp4",
		editor: {
			wallpaper: "#ffffff",
			zoomRegions: [],
			trimRegions: [],
			clipRegions: [],
			speedRegions: [],
			annotationRegions: [],
			audioRegions: [],
			autoCaptions: [],
		},
		...overrides,
	};
}

describe("hasUnsavedProjectChanges", () => {
	it("does not report changes before a project snapshot exists", () => {
		expect(hasUnsavedProjectChanges(null, createProjectData())).toBe(false);
	});

	it("reports changes when there is no saved baseline", () => {
		expect(hasUnsavedProjectChanges(createProjectData(), null)).toBe(true);
	});

	it("treats deeply equal snapshots as unchanged", () => {
		expect(hasUnsavedProjectChanges(createProjectData(), createProjectData())).toBe(false);
	});

	it("detects nested editor changes", () => {
		const current = createProjectData({
			editor: {
				...createProjectData().editor,
				zoomRegions: [
					{
						id: "zoom-1",
						startMs: 100,
						endMs: 500,
						focus: { cx: 0.4, cy: 0.6 },
						depth: 2,
					},
				],
			},
		});

		expect(hasUnsavedProjectChanges(current, createProjectData())).toBe(true);
	});

	it("detects array length changes", () => {
		const current = createProjectData({
			editor: {
				...createProjectData().editor,
				autoCaptions: [{ id: "caption-1", startMs: 0, endMs: 1_000, text: "hello" }],
			},
		});

		expect(hasUnsavedProjectChanges(current, createProjectData())).toBe(true);
	});

	it("detects webcam media attachment changes", () => {
		const saved = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: false,
					sourcePath: null,
					timeOffsetMs: 0,
					size: 28,
				},
			},
		});
		const current = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: true,
					sourcePath: "/Users/test/webcam.mp4",
					timeOffsetMs: 125,
					size: 28,
				},
			},
		});

		expect(hasUnsavedProjectChanges(current, saved)).toBe(true);
	});

	it.each([
		{ name: "replacement footage", change: { sourcePath: "/replacement.mp4" } },
		{ name: "removed footage", change: { enabled: false, sourcePath: null } },
		{ name: "visibility", change: { enabled: false } },
		{ name: "synchronization offset", change: { timeOffsetMs: 125 } },
	])("saves webcam $name changes independently", ({ change }) => {
		const webcam = { enabled: true, sourcePath: "/webcam.mp4", timeOffsetMs: 0, size: 28 };
		const saved = createProjectData({ editor: { ...createProjectData().editor, webcam } });
		const current = { ...saved, editor: { ...saved.editor, webcam: { ...webcam, ...change } } };
		expect(hasUnsavedProjectChanges(current, saved)).toBe(true);
	});

	it("detects persistent webcam presentation changes", () => {
		const saved = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: true,
					sourcePath: "/Users/test/webcam.mp4",
					timeOffsetMs: 0,
					size: 28,
				},
			},
		});
		const current = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: true,
					sourcePath: "/Users/test/webcam.mp4",
					timeOffsetMs: 0,
					size: 36,
				},
			},
		});

		expect(hasUnsavedProjectChanges(current, saved)).toBe(true);
	});

	it("detects webcam background blur changes", () => {
		const saved = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: true,
					sourcePath: "/Users/test/webcam.mp4",
					timeOffsetMs: 0,
					backgroundBlur: { enabled: false, amount: 12 },
				},
			},
		});
		const current = createProjectData({
			editor: {
				...createProjectData().editor,
				webcam: {
					enabled: true,
					sourcePath: "/Users/test/webcam.mp4",
					timeOffsetMs: 0,
					backgroundBlur: { enabled: true, amount: 12 },
				},
			},
		});

		expect(hasUnsavedProjectChanges(current, saved)).toBe(true);
	});
});

it("does not mark legacy export preferences as project edits", () => {
	const original = createProjectData();
	const legacy = {
		...original,
		editor: { ...original.editor, exportQuality: "high", mp4FrameRate: 60 },
	};
	expect(hasUnsavedProjectChanges(original, legacy)).toBe(false);
	expect(hasUnsavedProjectChanges(legacy, original)).toBe(false);
	expect(
		hasUnsavedProjectChanges(
			{ ...legacy, editor: { ...legacy.editor, wallpaper: "#000000" } },
			original,
		),
	).toBe(true);
});

it("still detects trim-only edits without an authoritative clip sequence", () => {
	const saved = createProjectData();
	const current = {
		...saved,
		editor: { ...saved.editor, trimRegions: [{ id: "trim-1", startMs: 500, endMs: 1000 }] },
	};
	expect(hasUnsavedProjectChanges(current, saved)).toBe(true);
});
