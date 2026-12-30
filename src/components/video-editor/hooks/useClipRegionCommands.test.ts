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

it("keeps surviving clip audio settings, inherits splits and forgets deleted clips", () => {
	const setSourceAudioTrackSettingsByClip = vi.fn();
	const commands = useClipRegionCommands({
		clipRegions: [
			{ id: "clip-1", startMs: 0, endMs: 3000, speed: 1 },
			{ id: "clip-2", startMs: 3000, endMs: 4000, speed: 1 },
		],
		nextClipIdRef: { current: 3 },
		setClipRegions: vi.fn(),
		setZoomRegions: vi.fn(),
		setAnnotationRegions: vi.fn(),
		setAudioRegions: vi.fn(),
		setSourceAudioTrackSettingsByClip,
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	expect(
		commands.handleCutSourceRanges([
			{ startMs: 1000, endMs: 2000 },
			{ startMs: 3000, endMs: 4000 },
		]),
	).toBe(true);
	const settings = { mic: { volume: 0.8, normalize: false } };
	const updated = setSourceAudioTrackSettingsByClip.mock.calls[0][0]({
		"clip-1": settings,
		"clip-2": { system: { volume: 0, normalize: true } },
	});
	expect(Object.keys(updated)).toHaveLength(2);
	expect(updated["clip-2"]).toBeUndefined();
	expect(updated["clip-1"]).toEqual(settings);
	expect(Object.values(updated)).toEqual([settings, settings]);
});
