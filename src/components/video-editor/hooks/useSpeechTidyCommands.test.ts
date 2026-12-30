import { afterEach, expect, it, vi } from "vitest";
import { useSpeechTidyCommands } from "./useSpeechTidyCommands";

vi.mock("@/components/ui/toast", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
const hooks = vi.hoisted(() => {
	let cursor = 0;
	let slots: unknown[] = [];
	function useRef<T>(current: T) {
		const i = cursor++;
		slots[i] ??= { current };
		return slots[i] as { current: T };
	}
	return {
		reset() {
			slots = [];
		},
		render<T>(fn: () => T) {
			cursor = 0;
			return fn();
		},
		useRef,
		useLayoutEffect: () => {},
		useCallback: (fn: unknown) => fn,
		useState<T>(initial: T) {
			const slot = useRef(initial);
			return [
				slot.current,
				(value: T | ((prev: T) => T)) => {
					slot.current =
						typeof value === "function"
							? (value as (prev: T) => T)(slot.current)
							: value;
				},
			];
		},
	};
});
vi.mock("react", () => hooks);
afterEach(() => {
	hooks.reset();
	vi.unstubAllGlobals();
});
function setup() {
	const detectRecordingSilence = vi.fn().mockResolvedValue({
		success: true,
		intervals: [{ startMs: 0, endMs: Infinity }],
	});
	const cancelRecordingSilence = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("window", { electronAPI: { detectRecordingSilence, cancelRecordingSilence } });
	const setClipRegions = vi.fn();
	const input = {
		t: (key: string) => key,
		videoPath: "/video.mp4",
		videoSourcePath: null,
		currentSourcePath: null,
		clipRegions: [{ id: "1", startMs: 0, endMs: 5000, speed: 1 }],
		autoCaptions: [
			{
				id: "a",
				text: "Er kommt um acht",
				startMs: 0,
				endMs: 2000,
				words: [
					{ text: "Er", startMs: 0, endMs: 300 },
					{ text: "kommt", startMs: 300, endMs: 800 },
					{ text: "um", startMs: 800, endMs: 1000 },
					{ text: "acht", startMs: 1000, endMs: 2000 },
				],
			},
		],
		setClipRegions,
		setSourceAudioTrackSettingsByClip: vi.fn(),
		setZoomRegions: vi.fn(),
		setAnnotationRegions: vi.fn(),
		setAudioRegions: vi.fn(),
		setAutoCaptions: vi.fn(),
		setSelectedClipId: vi.fn(),
		nextClipIdRef: { current: 2 },
	};
	return {
		input,
		cancelRecordingSilence,
		render: () => hooks.render(() => useSpeechTidyCommands(input)),
		detectRecordingSilence,
		setClipRegions,
	};
}
it("requires explicit term selection when original speech may be in another language", async () => {
	const { render, setClipRegions } = setup();
	await render().handleRemoveFillerWords();
	expect(render().tidyPreview).toMatchObject({ kind: "filler", ranges: [], removedMs: 0 });
	render().handleApplyTidyPreview();
	expect(setClipRegions).not.toHaveBeenCalled();
	render().handleFillerChange("um", true);
	expect(render().tidyPreview).toMatchObject({
		removedMs: 200,
		ranges: [{ startMs: 800, endMs: 1000 }],
	});
	render().handleApplyTidyPreview();
	expect(setClipRegions).toHaveBeenCalledWith([
		expect.objectContaining({ sourceStartMs: 0, endMs: 800 }),
		expect.objectContaining({ sourceStartMs: 1000, endMs: 4800 }),
	]);
});
it("does not reopen a cancelled filler preview when earlier silence detection completes", async () => {
	const { render, detectRecordingSilence } = setup();
	detectRecordingSilence.mockResolvedValue({
		success: true,
		intervals: [{ startMs: 2000, endMs: 4000 }],
	});
	const pending = render().handleRemoveDeadAir();
	await render().handleRemoveFillerWords();
	render().handleCancelTidyPreview();
	await pending;
	expect(render().tidyPreview).toBeNull();
});
it("clears the old preview when the next search has no results", async () => {
	const { render, detectRecordingSilence } = setup();
	await render().handleRemoveFillerWords();
	detectRecordingSilence.mockResolvedValue({ success: true, intervals: [] });
	await render().handleRemoveDeadAir();
	expect(render().tidyPreview).toBeNull();
});

it("discards a pending filler scan when cancelled", async () => {
	const { render, cancelRecordingSilence } = setup();
	const pending = render().handleRemoveFillerWords();
	expect(render().analyzing).toBe("filler");
	render().handleCancelTidyPreview();
	await pending;
	expect(cancelRecordingSilence).toHaveBeenCalledOnce();
	expect(render().tidyPreview).toBeNull();
	expect(render().analyzing).toBeNull();
});
it("keeps the last clip, captions and audio mix when a filler spans all footage", async () => {
	const { render, input } = setup();
	input.clipRegions[0].endMs = 300;
	await render().handleRemoveFillerWords();
	render().handleFillerChange("er", true);
	expect(render().tidyPreview?.removesAll).toBe(true);
	render().handleApplyTidyPreview();
	expect(input.setClipRegions).not.toHaveBeenCalled();
	expect(input.setAutoCaptions).not.toHaveBeenCalled();
	expect(input.setSourceAudioTrackSettingsByClip).not.toHaveBeenCalled();
	render().handleFillerChange("er", false);
	expect(render().tidyPreview?.removesAll).toBe(false);
});
it("offers only whole fillers covered by silence on other tracks", async () => {
	const { render, detectRecordingSilence } = setup();
	detectRecordingSilence.mockResolvedValue({
		success: true,
		intervals: [{ startMs: 0, endMs: 950 }],
	});
	await render().handleRemoveFillerWords();
	expect(detectRecordingSilence).toHaveBeenCalledWith({
		videoPath: "/video.mp4",
		protectOtherTracks: true,
	});
	expect(render().tidyPreview?.choices?.map((choice) => choice.term)).toEqual(["er"]);
});
it("does not cut fillers if another track cannot be checked", async () => {
	const { render, detectRecordingSilence, setClipRegions } = setup();
	detectRecordingSilence.mockResolvedValue({ success: false });
	await render().handleRemoveFillerWords();
	expect(render().tidyPreview).toBeNull();
	expect(render().analyzing).toBeNull();
	render().handleApplyTidyPreview();
	expect(setClipRegions).not.toHaveBeenCalled();
});

it("keeps the trailing audio margin on a trimmed clip inside a longer pause", async () => {
	const { input, render } = setup();
	Object.assign(input.clipRegions[0], { sourceStartMs: 1500, endMs: 300 });
	await render().handleRemoveDeadAir();
	expect(render().tidyPreview).toMatchObject({
		kind: "dead-air",
		removedMs: 175,
		removesAll: false,
	});
	render().handleApplyTidyPreview();
	expect(input.setClipRegions).toHaveBeenCalledWith([
		expect.objectContaining({ sourceStartMs: 1675, endMs: 125 }),
	]);
});
