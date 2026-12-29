import { describe, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
vi.mock("@/components/ui/toast", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));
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
		setZoomRegions = vi.fn(),
		setAudioRegions = vi.fn(),
		setAnnotationRegions = vi.fn();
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
		setAnnotationRegions,
		setAudioRegions,
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	commands.handleFreezeFrameDurationChange("a", "f", 1000);
	expect(setClipRegions).toHaveBeenCalledWith([
		expect.objectContaining({ endMs: 5000 }),
		expect.objectContaining({ startMs: 7000 }),
	]);
	expect(setZoomRegions).toHaveBeenCalledWith([zoom]);
	const crossing = { id: "crossing", startMs: 5500, endMs: 6500 };
	expect(setAnnotationRegions.mock.calls[0][0]([crossing])).toEqual([
		{ ...crossing, startMs: 4500 },
	]);
	const gap = { id: "independent", startMs: 6100, endMs: 6500 };
	const attached = { id: "attached", startMs: 3000, endMs: 3300 };
	for (const update of [setAudioRegions, setAnnotationRegions]) {
		expect(update.mock.calls[0][0]([gap, attached])).toEqual([
			gap,
			{ ...attached, startMs: 2000, endMs: 2300 },
		]);
	}
});

it("accepts a trim ending at a hold boundary but rejects either edge inside the hold", () => {
	const setClipRegions = vi.fn();
	const hold = { id: "f", offsetMs: 500, durationMs: 500 };
	const commands = useClipRegionCommands({
		clipRegions: [{ id: "a", startMs: 0, endMs: 2000, speed: 1, freezeFrames: [hold] }],
		sourceDurationMs: 1500,
		t: (key: string) => key,
		setClipRegions,
		setZoomRegions: vi.fn(),
		setAnnotationRegions: vi.fn(),
		setAudioRegions: vi.fn(),
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	expect(commands.handleClipSpanChange("a", { start: 0, end: 750 })).toBe(false);
	expect(toast.warning).toHaveBeenCalledWith(
		"editor.timeline.freezeTrimBlocked",
		expect.objectContaining({ id: "freeze-trim-blocked" }),
	);
	expect(commands.handleClipSpanChange("a", { start: 750, end: 2000 })).toBe(false);
	expect(setClipRegions).not.toHaveBeenCalled();
	expect(commands.handleClipSpanChange("a", { start: 0, end: 1000 })).toBe(true);
	expect(setClipRegions).toHaveBeenCalledWith([
		expect.objectContaining({ startMs: 0, endMs: 1000, freezeFrames: [hold] }),
	]);
});

it("retains gap overlays and audio when the following clip moves with a hold", () => {
	const setAnnotationRegions = vi.fn();
	const setAudioRegions = vi.fn();
	const commands = useClipRegionCommands({
		clipRegions: [
			{ id: "a", startMs: 0, endMs: 1000, speed: 1 },
			{
				id: "b",
				startMs: 2000,
				endMs: 4000,
				speed: 1,
				freezeFrames: [{ id: "f", offsetMs: 500, durationMs: 1000 }],
			},
			{ id: "c", startMs: 4000, endMs: 5000, speed: 1 },
		],
		zoomRegions: [],
		setClipRegions: vi.fn(),
		setZoomRegions: vi.fn(),
		setAnnotationRegions,
		setAudioRegions,
	} as unknown as Parameters<typeof useClipRegionCommands>[0]);
	commands.handleFreezeFrameDurationChange("b", "f", 500);
	const gap = { id: "gap", startMs: 1200, endMs: 1600 };
	const attached = { id: "attached", startMs: 4200, endMs: 4600 };
	for (const update of [setAnnotationRegions, setAudioRegions]) {
		expect(update.mock.calls[0][0]([gap, attached])).toEqual([
			gap,
			{ ...attached, startMs: 3700, endMs: 4100 },
		]);
	}
});
