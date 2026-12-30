import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_BROWSER_MICROPHONE_PROFILE } from "./recordingMicrophoneFallback";
import { useRecorderState } from "./useRecorderState";
import { useRecorderSubscriptions } from "./useRecorderSubscriptions";

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
const slots: unknown[] = [];
let cursor = 0;
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useCallback: (callback: unknown) => callback,
	useRef: (current: unknown) => {
		const index = cursor++;
		slots[index] ??= { current };
		return slots[index];
	},
	useState: (initial: unknown) => {
		const index = cursor++;
		if (index >= slots.length)
			slots[index] = typeof initial === "function" ? initial() : initial;
		return [
			slots[index],
			(value: unknown) => {
				slots[index] = value;
			},
		];
	},
	useEffect: (effect: () => void | (() => void)) => effects.push(effect),
}));
vi.mock("@/components/ui/toast", () => ({ toast: { error: vi.fn() } }));
afterEach(() => {
	slots.length = 0;
	effects.splice(0);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
it("preserves track state across broadcasts and clears only audio on native device loss", () => {
	let broadcast!: (state: { recording: boolean }) => void;
	let changed!: (active: boolean) => void;
	const unsubscribe = vi.fn();
	vi.stubGlobal("window", {
		electronAPI: {
			onRecordingStateChanged: (listener: typeof broadcast) => {
				broadcast = listener;
				return vi.fn();
			},
			onRecordingSystemAudioChanged: (listener: typeof changed) => {
				changed = listener;
				return unsubscribe;
			},
		},
	});
	function renderState() {
		cursor = 0;
		return useRecorderState({
			browserMicrophoneProfile: { current: DEFAULT_BROWSER_MICROPHONE_PROFILE },
			requestedBrowserMicrophoneProfile: { current: null },
		});
	}
	const state = renderState();
	useRecorderSubscriptions({
		...state,
		stopWebcamRecorder: vi.fn().mockResolvedValue(null),
		cleanupCapturedMedia: vi.fn(),
	} as unknown as Parameters<typeof useRecorderSubscriptions>[0]);
	const dispose = effects.shift()?.();
	state.nativeScreenRecording.current = true;
	state.setRecording(true, true);
	broadcast({ recording: true });
	expect(renderState().recordingSystemAudio).toBe(true);
	changed(false);
	broadcast({ recording: true });
	expect(renderState()).toMatchObject({ recording: true, recordingSystemAudio: false });
	changed(true);
	expect(renderState().recordingSystemAudio).toBe(true);
	expect(state.nativeSystemAudioFailed.current).toBe(false);
	state.nativeScreenRecording.current = false;
	state.setRecording(true, true);
	changed(false);
	expect(renderState().recordingSystemAudio).toBe(true);
	broadcast({ recording: false });
	expect(renderState()).toMatchObject({ recording: false, recordingSystemAudio: false });
	dispose?.();
	expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each([
	[false, true],
	[true, true],
	[false, false],
])("preserves the interrupted microphone (state IPC rejected %s, editor available %s)", async (stateFails, adopt) => {
	let interrupted!: (state: { message: string; reason: string }) => void;
	let finishMicrophone!: (blob: Blob) => void;
	const microphone = new Promise<Blob>((resolve) => {
		finishMicrophone = resolve;
	});
	let metadataAlive = true;
	const recover = vi.fn(async (blob: Promise<Blob | null>, delay: number) => {
		expect(await blob).toBeInstanceOf(Blob);
		expect(delay).toBe(273);
		expect(metadataAlive).toBe(true);
		return "/recordings/recovered.mp4";
	});
	const cleanup = vi.fn(() => {
		metadataAlive = false;
	});
	const stopMic = vi.fn(() => microphone);
	const stopWebcam = vi.fn().mockResolvedValue(null);
	vi.stubGlobal("window", {
		electronAPI: {
			onRecordingInterrupted: (listener: typeof interrupted) => {
				interrupted = listener;
				return vi.fn();
			},
			setRecordingState: vi.fn().mockImplementation(async () => {
				if (stateFails) throw new Error("IPC lost");
			}),
			openSourceSelector: vi.fn(),
		},
	});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const handoff = Promise.withResolvers<boolean>();
	const context = {
		openLoadingEditor: vi.fn(() => handoff.promise),
		notifyRecordingFinalizationFailure: vi.fn(),
		stopRecording: { current: vi.fn() },
		setRecording: vi.fn(),
		recordingStartGeneration: { current: 1 },
		nativeScreenRecording: { current: true },
		nativeWindowsRecording: { current: false },
		nativeWarmStartActive: { current: false },
		cleanupCapturedMedia: cleanup,
		recoverNativeRecordingSession: recover,
		hasPromptedForReselect: { current: false },
		nativeStopRequestInFlight: { current: false },
		discardActiveNativeCapture: vi.fn(),
		pendingNativeCleanupPath: { current: null },
		mediaRecorder: { current: null },
		stopMicFallbackRecorder: stopMic,
		stopWebcamRecorder: stopWebcam,
		microphoneFallback: { startDelayMs: 273 },
	};
	useRecorderSubscriptions(context as unknown as Parameters<typeof useRecorderSubscriptions>[0]);
	effects.splice(0).forEach((effect) => effect());
	interrupted({ message: "Capture interrupted", reason: "window-unavailable" });
	expect(stopMic).toHaveBeenCalledOnce();
	expect(cleanup).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(context.openLoadingEditor).toHaveBeenCalledOnce());
	expect(recover).not.toHaveBeenCalled();
	handoff.resolve(adopt);
	finishMicrophone(new Blob(["retained microphone tail"]));
	await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce());
	expect(recover).toHaveBeenCalledExactlyOnceWith(microphone, 273, adopt, expect.any(Promise));
	expect(context.notifyRecordingFinalizationFailure).not.toHaveBeenCalled();
	expect(stopWebcam).toHaveBeenCalledOnce();
	expect(window.electronAPI.openSourceSelector).not.toHaveBeenCalled();
});
