import { expect, it, vi } from "vitest";
import { createClipPlayback } from "./clipPlayback";
import { usePreviewMediaState } from "./usePreviewMediaState";

// Retain hook state across renders and control when passive effects run relative to decoder seeks.
const slots: unknown[] = [];
let index = 0;
const effects: Array<() => void> = [];
vi.mock("react", () => ({
	useRef: (current: unknown) => {
		const slot = index++;
		slots[slot] ??= { current };
		return slots[slot];
	},
	useState: (initial: unknown) => {
		const slot = index++;
		if (!(slot in slots)) slots[slot] = initial;
		return [
			slots[slot],
			(value: unknown) => {
				slots[slot] = value;
			},
		];
	},
	useCallback: (callback: unknown) => callback,
	useEffect: (effect: () => void) => effects.push(effect),
}));
vi.mock("./usePreviewVideoReady", () => ({ usePreviewVideoReady: () => true }));
vi.mock("./previewVideoSource", () => ({ PreviewVideoSource: class {} }));

it("keeps the decoder and rendered source clock together across endpoint render effects", () => {
	const clips = [
		{ id: "fast", startMs: 0, endMs: 63, sourceStartMs: 0, sourceEndMs: 1015, speed: 16 },
	];
	function usePreview() {
		index = 0;
		return usePreviewMediaState({
			videoPath: "recording.mp4",
			timelineTime: 0.063,
			clipRegions: clips,
			onError: vi.fn(),
			isPlaying: false,
			suspendRendering: false,
		});
	}
	const flush = () => {
		for (const effect of effects.splice(0)) effect();
	};
	const media = usePreview();
	flush();
	const video = { duration: 2, currentTime: 0, seeking: false } as HTMLVideoElement;
	const playback = createClipPlayback({
		video,
		getClips: () => clips,
		onTime: (_, source) => {
			if (source !== null) media.currentTimeRef.current = source * 1000;
		},
		onEndpointFrameChange: media.setEndpointFrame,
		onPlaying: vi.fn(),
		onError: vi.fn(),
	});
	media.clipPlaybackRef.current = playback;
	playback.seek(0.063, 242 / 240);
	const selected = usePreview();
	flush();
	expect(selected.currentTime).toBeCloseTo(242 / 240, 8);
	expect(selected.currentTimeRef.current / 1000).toBeCloseTo(video.currentTime, 6);
	playback.seek(0.063, 243 / 240);
	const next = usePreview();
	expect(next.currentTime).toBeCloseTo(243 / 240, 8);
	// An older render must not overwrite a newer seek at the same playhead position.
	playback.seek(0.063, 242 / 240);
	flush();
	expect(next.currentTimeRef.current / 1000).toBeCloseTo(242 / 240, 8);
	playback.seek(0.063);
	expect(usePreview().currentTime).toBeCloseTo(1.015, 8);
	flush();
});
