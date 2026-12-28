import { afterEach, beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => {
	const slots: unknown[] = [];
	let cursor = 0;
	let effects: (() => void)[] = [];
	return {
		reset() {
			slots.length = 0;
			cursor = 0;
			effects = [];
		},
		render<T>(render: () => T): T {
			cursor = 0;
			effects = [];
			const value = render();
			for (const effect of effects) effect();
			return value;
		},
		useCallback: <T>(value: T) => value,
		useRef<T>(current: T) {
			const index = cursor++;
			slots[index] ??= { current };
			return slots[index] as { current: T };
		},
		useState<T>(initial: T) {
			const index = cursor++;
			let state = slots[index] as { value: T; set: (value: T) => void } | undefined;
			if (!state) {
				const created = {
					value: initial,
					set: (value: T) => {
						created.value = value;
					},
				};
				slots[index] = created;
				state = created;
			}
			return [state.value, state.set] as const;
		},
		useEffect(effect: () => void, _deps: readonly unknown[]) {
			const index = cursor++;
			if (!slots[index]) {
				slots[index] = true;
				effects.push(effect);
			}
		},
	};
});
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...hooks }));
vi.mock("@/lib/auth/recordlyAuth", () => ({ hasRecordlySession: async () => true }));

import { useRecorderPreferences } from "./useRecorderPreferences";

let preferences!: (value: unknown) => void;
let countdown!: (value: unknown) => void;
const savedPreferences = vi.fn();
const savedCountdown = vi.fn();
beforeEach(() => {
	hooks.reset();
	vi.clearAllMocks();
	const pendingPreferences = new Promise((resolve) => {
		preferences = resolve;
	});
	const pendingCountdown = new Promise((resolve) => {
		countdown = resolve;
	});
	vi.stubGlobal("window", {
		electronAPI: {
			getPlatform: async () => "darwin",
			getRecordingPreferences: () => pendingPreferences,
			getCountdownDelay: () => pendingCountdown,
			setRecordingPreferences: savedPreferences,
			setCountdownDelay: savedCountdown,
		},
	});
});
afterEach(() => vi.unstubAllGlobals());
const flush = async () => {
	await Promise.resolve();
	await Promise.resolve();
};
const stored = {
	success: true,
	microphoneEnabled: false,
	microphoneDeviceId: "stored-mic",
	systemAudioEnabled: true,
	webcamEnabled: true,
	webcamDeviceId: "stored-camera",
};

it("preserves immediate edits while restoring untouched fields from delayed preferences", async () => {
	const initial = hooks.render(useRecorderPreferences);
	initial.persistMicrophoneEnabled(true);
	initial.persistMicrophoneDeviceId("chosen-mic");
	initial.persistWebcamEnabled(false);
	initial.setCountdownDelay(0);
	preferences(stored);
	countdown({ success: true, delay: 5 });
	await flush();
	const current = hooks.render(useRecorderPreferences);
	expect(current).toMatchObject({
		microphoneEnabled: true,
		microphoneDeviceId: "chosen-mic",
		webcamEnabled: false,
		countdownDelay: 0,
		systemAudioEnabled: true,
		webcamDeviceId: "stored-camera",
	});
	expect(savedPreferences.mock.calls).toEqual([
		[{ microphoneEnabled: true }],
		// The selection is saved in selection order; its label follows once the
		// browser has been enumerated, and only when one is found.
		[{ microphoneDeviceId: "chosen-mic", microphoneDeviceLabel: undefined }],
		[{ webcamEnabled: false }],
	]);
	expect(savedCountdown).toHaveBeenCalledExactlyOnceWith(0);
});

it("preserves explicit false/default-device edits even when state values have not changed", async () => {
	const initial = hooks.render(useRecorderPreferences);
	initial.setMicrophoneEnabled(false);
	initial.persistSystemAudioEnabled(false);
	initial.persistWebcamDeviceId(undefined);
	preferences({ ...stored, microphoneEnabled: true });
	countdown({ success: true, delay: 0 });
	await flush();
	const current = hooks.render(useRecorderPreferences);
	expect(current).toMatchObject({
		microphoneEnabled: false,
		systemAudioEnabled: false,
		webcamDeviceId: undefined,
		microphoneDeviceId: "stored-mic",
		webcamEnabled: true,
		countdownDelay: 0,
	});
	expect(savedPreferences.mock.calls).toEqual([
		[{ systemAudioEnabled: false }],
		[{ webcamDeviceId: undefined, webcamDeviceLabel: undefined }],
	]);
});

it("restores a saved camera whose device ID changed, by its label", async () => {
	const enumerateDevices = vi.fn().mockResolvedValue([
		{ kind: "videoinput", deviceId: "rotated-camera", label: "USB Camera Pro" },
		{ kind: "audioinput", deviceId: "rotated-mic", label: "Headset" },
	]);
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
	hooks.render(useRecorderPreferences);
	preferences({
		...stored,
		microphoneDeviceId: "saved-mic",
		microphoneDeviceLabel: "Headset",
		webcamDeviceLabel: "USB Camera Pro",
	});
	countdown({ success: true, delay: 0 });
	await flush();
	await flush();
	expect(hooks.render(useRecorderPreferences)).toMatchObject({
		microphoneDeviceId: "rotated-mic",
		webcamDeviceId: "rotated-camera",
	});
	// Restoring picks what to open now and never rewrites the saved selection.
	expect(savedPreferences).not.toHaveBeenCalled();
});

it("falls back to the default camera when the saved camera is gone", async () => {
	const enumerateDevices = vi
		.fn()
		.mockResolvedValue([
			{ kind: "videoinput", deviceId: "other-camera", label: "Other camera" },
		]);
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
	hooks.render(useRecorderPreferences);
	preferences({ ...stored, microphoneDeviceId: undefined, webcamDeviceLabel: "Unplugged" });
	countdown({ success: true, delay: 0 });
	await flush();
	await flush();
	expect(hooks.render(useRecorderPreferences).webcamDeviceId).toBeUndefined();
	// A device that is only unplugged for this session keeps its saved selection.
	expect(savedPreferences).not.toHaveBeenCalled();
});

it("publishes the saved selection before the browser can be enumerated", async () => {
	let listDevices!: (devices: unknown[]) => void;
	const pending = new Promise<unknown[]>((resolve) => {
		listDevices = resolve;
	});
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: () => pending } });
	hooks.render(useRecorderPreferences);
	preferences({ ...stored, microphoneEnabled: true, microphoneDeviceLabel: "Headset" });
	countdown({ success: true, delay: 0 });
	await flush();
	// A recording that starts now keeps the saved inputs rather than losing them.
	expect(hooks.render(useRecorderPreferences)).toMatchObject({
		microphoneEnabled: true,
		microphoneDeviceId: "stored-mic",
		webcamEnabled: true,
		webcamDeviceId: "stored-camera",
	});
	listDevices([
		{ kind: "audioinput", deviceId: "rotated-mic", label: "Headset" },
		{ kind: "videoinput", deviceId: "stored-camera", label: "Camera A" },
	]);
	await flush();
	await flush();
	expect(hooks.render(useRecorderPreferences)).toMatchObject({
		microphoneDeviceId: "rotated-mic",
		webcamDeviceId: "stored-camera",
	});
	expect(savedPreferences).not.toHaveBeenCalled();
});

it("keeps the newest selection when an older label lookup finishes last", async () => {
	const pendingLabels: ((devices: unknown[]) => void)[] = [];
	vi.stubGlobal("navigator", {
		mediaDevices: {
			enumerateDevices: () =>
				new Promise<unknown[]>((resolve) => {
					pendingLabels.push(resolve);
				}),
		},
	});
	const initial = hooks.render(useRecorderPreferences);
	initial.persistWebcamDeviceId("camera-a");
	initial.persistWebcamDeviceId(undefined);
	pendingLabels[0]([{ kind: "videoinput", deviceId: "camera-a", label: "Camera A" }]);
	await flush();
	await flush();
	expect(savedPreferences.mock.calls).toEqual([
		[{ webcamDeviceId: "camera-a", webcamDeviceLabel: undefined }],
		[{ webcamDeviceId: undefined, webcamDeviceLabel: undefined }],
	]);
});

it("keeps a known label when the same device is saved and enumeration fails", async () => {
	const enumerateDevices = vi
		.fn()
		.mockResolvedValueOnce([{ kind: "audioinput", deviceId: "stored-mic", label: "Headset" }])
		.mockResolvedValueOnce([
			{ kind: "videoinput", deviceId: "stored-camera", label: "Camera A" },
		])
		.mockRejectedValue(new Error("devices unavailable"));
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
	hooks.render(useRecorderPreferences);
	preferences({ ...stored, microphoneDeviceLabel: "Headset", webcamDeviceLabel: "Camera A" });
	countdown({ success: true, delay: 0 });
	await flush();
	await flush();
	const current = hooks.render(useRecorderPreferences);
	savedPreferences.mockClear();
	current.persistWebcamDeviceId("stored-camera");
	await flush();
	await flush();
	expect(savedPreferences.mock.calls).toEqual([
		[{ webcamDeviceId: "stored-camera", webcamDeviceLabel: "Camera A" }],
	]);
});
