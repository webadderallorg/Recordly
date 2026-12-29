import { describe, expect, it, vi } from "vitest";
import type { ClipRegion } from "../types";
import { useClipRegionCommands } from "./useClipRegionCommands";

vi.mock("react", async (importOriginal) => ({
	...(await importOriginal<typeof import("react")>()),
	useCallback: (callback: unknown) => callback,
}));

describe("clip split selection", () => {
	it("selects the middle section after two cuts so Delete removes it", () => {
		let clips: ClipRegion[] = [{ id: "original", startMs: 0, endMs: 3_000, speed: 1 }];
		let selectedClipId: string | null = null;
		const nextClipIdRef = { current: 1 };
		const setClipRegions = (
			value: ClipRegion[] | ((current: ClipRegion[]) => ClipRegion[]),
		) => {
			clips = typeof value === "function" ? value(clips) : value;
		};
		const setSelectedClipId = (value: string | null) => {
			selectedClipId = value;
		};
		const commands = () =>
			useClipRegionCommands({
				clipRegions: clips,
				selectedClipId,
				sourceDurationMs: 3_000,
				nextClipIdRef,
				nextZoomIdRef: { current: 1 },
				zoomRegions: [],
				getSourceAudioTrackSettingsForClip: () => ({}),
				setSourceAudioTrackSettingsByClip: () => {},
				setClipRegions,
				setSelectedClipId,
				setZoomRegions: () => {},
				setAnnotationRegions: () => {},
				setAudioRegions: () => {},
				setSelectedZoomId: () => {},
				setSelectedAnnotationId: () => {},
				setSelectedAudioId: () => {},
				setSelectedCaptionId: () => {},
				setActiveEffectSection: () => {},
				t: (key) => key,
			});

		commands().handleClipSplit(1_000);
		expect(selectedClipId).toBe(clips[0].id);
		selectedClipId = null;
		commands().handleClipSplit(2_000);
		expect(selectedClipId).toBe(clips[1].id);
		commands().handleClipDelete(selectedClipId!);
		expect(clips).toMatchObject([
			{ startMs: 0, endMs: 1_000 },
			{ startMs: 1_000, endMs: 2_000, sourceStartMs: 2_000 },
		]);
	});
});

it("declines empty splits and trims before committing editor state", () => {
	const setClipRegions = vi.fn();
	const commands = useClipRegionCommands({
		clipRegions: [{ id: "slow", startMs: 0, endMs: 1000, speed: 0.25 }],
		nextClipIdRef: { current: 1 },
		sourceDurationMs: 250,
		setClipRegions,
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	expect(commands.handleClipSplit(1)).toBe(false);
	expect(commands.handleClipSpanChange("slow", { start: 0, end: 1 })).toBe(false);
	expect(setClipRegions).not.toHaveBeenCalled();
});

it("applies the planned freeze without closing a gap or dropping its independent zoom", () => {
	const setClipRegions = vi.fn(),
		setZoomRegions = vi.fn();
	const zoom = { id: "gap", startMs: 6100, endMs: 6500, depth: 2, focus: { cx: 0.5, cy: 0.5 } };
	const commands = useClipRegionCommands({
		clipRegions: [
			{
				id: "a",
				startMs: 0,
				endMs: 6000,
				speed: 1,
				freezeFrames: [{ id: "f", offsetMs: 500, durationMs: 2000 }],
			},
			{ id: "b", startMs: 7000, endMs: 9000, speed: 1 },
		],
		zoomRegions: [zoom],
		setClipRegions,
		setZoomRegions,
		setAnnotationRegions: vi.fn(),
		setAudioRegions: vi.fn(),
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	commands.handleFreezeFrameDurationChange("a", "f", 1000);
	expect(setClipRegions).toHaveBeenCalledWith([
		expect.objectContaining({ endMs: 5000 }),
		expect.objectContaining({ startMs: 7000 }),
	]);
	expect(setZoomRegions).toHaveBeenCalledWith([zoom]);
});
