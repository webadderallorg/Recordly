import { afterEach, beforeEach, expect, it, vi } from "vitest";

const warning = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ toast: { warning } }));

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
		useEffect(effect: () => void | (() => void), deps: readonly unknown[]) {
			const index = cursor++;
			const previous = slots[index] as
				| { deps: readonly unknown[]; cleanup?: () => void }
				| undefined;
			if (!previous || deps.some((value, i) => value !== previous.deps[i])) {
				effects.push(() => {
					previous?.cleanup?.();
					slots[index] = { deps, cleanup: effect() };
				});
			}
		},
	};
});
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...hooks }));
vi.mock("@/lib/auth/recordlyAuth", () => ({ hasRecordlySession: async () => true }));

import { useLaunchBlurSync, useRecorderPreferences } from "./useRecorderPreferences";

let preferences!: (value: unknown) => void;
let countdown!: (value: unknown) => void;
const savedPreferences = vi.fn().mockResolvedValue({ success: true });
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
		[{ microphoneDeviceId: "chosen-mic" }],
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
		[{ webcamDeviceId: undefined }],
	]);
});

it("refreshes the retained HUD from the editor before the next recording", async () => {
	const hud = hooks.render(useRecorderPreferences);
	preferences(stored);
	await flush();
	Object.assign(window.electronAPI, {
		getRecordingPreferences: async () => ({
			...stored,
			webcamBackgroundBlur: { enabled: true, amount: 50 },
		}),
	});
	expect(await hud.refreshWebcamBackgroundBlur()).toEqual({ enabled: true, amount: 20 });
	expect(hooks.render(useRecorderPreferences).webcamBackgroundBlur).toEqual({
		enabled: true,
		amount: 20,
	});
});

it.each([
	false,
	true,
])("uses initial blur during an overlapping refresh (success=%s)", async (success) => {
	const hud = hooks.render(useRecorderPreferences);
	const refresh = Promise.withResolvers<unknown>();
	Object.assign(window.electronAPI, { getRecordingPreferences: () => refresh.promise });
	const pending = hud.refreshWebcamBackgroundBlur();
	const initial = { enabled: true, amount: 14 };
	const newer = { enabled: true, amount: 18 };
	preferences({ ...stored, webcamBackgroundBlur: initial });
	await flush();
	refresh.resolve({ ...stored, success, webcamBackgroundBlur: newer });
	const expected = success ? newer : initial;
	await expect(pending).resolves.toEqual(expected);
	expect(hooks.render(useRecorderPreferences).webcamBackgroundBlur).toEqual(expected);
});

it("keeps a manual HUD change made while the refresh is pending", async () => {
	const hud = hooks.render(useRecorderPreferences);
	const pending = hud.refreshWebcamBackgroundBlur();
	const blur = { enabled: true, amount: 14 };
	hud.persistWebcamBackgroundBlur(blur);
	preferences(stored);
	await expect(pending).resolves.toEqual(blur);
});

it("keeps an unsaved selection through late acknowledgements, then accepts editor changes", async () => {
	const hud = hooks.render(useRecorderPreferences);
	preferences({ ...stored, webcamBackgroundBlur: { enabled: false, amount: 12 } });
	await flush();
	const first = Promise.withResolvers<{ success: boolean }>();
	savedPreferences
		.mockReturnValueOnce(first.promise)
		.mockResolvedValueOnce({ success: false })
		.mockResolvedValueOnce({ success: true });
	const older = hud.persistWebcamBackgroundBlur({ enabled: true, amount: 10 });
	const choice = { enabled: true, amount: 14 };
	await hud.persistWebcamBackgroundBlur(choice);
	first.resolve({ success: true });
	await older;
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(choice);
	await hud.persistWebcamBackgroundBlur(choice);
	const fromEditor = { enabled: true, amount: 19 };
	Object.assign(window.electronAPI, {
		getRecordingPreferences: async () => ({ ...stored, webcamBackgroundBlur: fromEditor }),
	});
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(fromEditor);
});
it("retains the loaded blur setting when a later read fails", async () => {
	const hud = hooks.render(useRecorderPreferences);
	const choice = { enabled: true, amount: 14 };
	preferences({ ...stored, webcamBackgroundBlur: choice });
	await flush();
	Object.assign(window.electronAPI, {
		getRecordingPreferences: async () => ({
			...stored,
			success: false,
			webcamBackgroundBlur: { enabled: false, amount: 12 },
		}),
	});
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(choice);
});

it("previews a blur drag immediately and records the latest choice before commit", async () => {
	const hud = hooks.render(useRecorderPreferences);
	preferences(stored);
	await flush();
	for (const amount of [13, 15, 18])
		await hud.persistWebcamBackgroundBlur({ enabled: true, amount }, "preview");
	const choice = { enabled: true, amount: 18 };
	expect(hooks.render(useRecorderPreferences).webcamBackgroundBlur).toEqual(choice);
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(choice);
	expect(savedPreferences).not.toHaveBeenCalled();
	await hud.persistWebcamBackgroundBlur(choice);
	expect(savedPreferences).toHaveBeenCalledExactlyOnceWith({ webcamBackgroundBlur: choice });
});

it.each([
	"rejected",
	"unsuccessful",
])("keeps the active choice and offers retry when a blur save is %s", async (failure) => {
	const hud = hooks.render(useRecorderPreferences);
	preferences(stored);
	await flush();
	const choice = { enabled: true, amount: 16 };
	if (failure === "rejected")
		savedPreferences.mockRejectedValueOnce(new Error("IPC unavailable"));
	else savedPreferences.mockResolvedValueOnce({ success: false });
	await hud.persistWebcamBackgroundBlur(choice);
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(choice);
	expect(warning).toHaveBeenCalledOnce();
	const retry = warning.mock.calls[0][1].action.onClick;
	retry();
	await flush();
	expect(savedPreferences).toHaveBeenCalledTimes(2);
	expect(savedPreferences).toHaveBeenLastCalledWith({ webcamBackgroundBlur: choice });
	const editorChoice = { enabled: false, amount: 9 };
	Object.assign(window.electronAPI, {
		getRecordingPreferences: async () => ({ ...stored, webcamBackgroundBlur: editorChoice }),
	});
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(editorChoice);
	retry();
	expect(savedPreferences).toHaveBeenCalledTimes(2);
});

it("ignores stale failure notices and retry actions after a newer choice", async () => {
	const hud = hooks.render(useRecorderPreferences);
	const pending = Promise.withResolvers<{ success: boolean }>();
	savedPreferences.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ success: false });
	const older = hud.persistWebcamBackgroundBlur({ enabled: true, amount: 8 });
	await hud.persistWebcamBackgroundBlur({ enabled: true, amount: 10 });
	pending.resolve({ success: false });
	await older;
	expect(warning).toHaveBeenCalledOnce();
	const latest = { enabled: true, amount: 15 };
	await hud.persistWebcamBackgroundBlur(latest, "preview");
	warning.mock.calls[0][1].action.onClick();
	expect(savedPreferences).toHaveBeenCalledTimes(2);
	await expect(hud.refreshWebcamBackgroundBlur()).resolves.toEqual(latest);
});

it("syncs committed editor blur to a retained HUD without replacing a take or a slider edit", async () => {
	let changed!: () => void;
	const unsubscribe = vi.fn();
	Object.assign(window.electronAPI, {
		onWebcamBlurPreferenceChanged: (listener: () => void) => {
			changed = listener;
			return unsubscribe;
		},
	});
	const render = (busy = false) =>
		hooks.render(() => {
			const hud = useRecorderPreferences();
			useLaunchBlurSync(busy, hud.refreshWebcamBackgroundBlur);
			return hud;
		});
	render();
	preferences(stored);
	await flush();
	const first = { enabled: true, amount: 17 };
	const next = { enabled: false, amount: 8 };
	const read = vi.fn().mockResolvedValue({ ...stored, webcamBackgroundBlur: first });
	Object.assign(window.electronAPI, { getRecordingPreferences: read });
	changed();
	await flush();
	expect(render().webcamBackgroundBlur).toEqual(first);
	render(true);
	expect(unsubscribe).toHaveBeenCalled();
	read.mockResolvedValue({ ...stored, webcamBackgroundBlur: next });
	changed();
	await flush();
	expect(render(true).webcamBackgroundBlur).toEqual(first);
	expect(read).toHaveBeenCalledOnce();
	render();
	await flush();
	const hud = render();
	expect(hud.webcamBackgroundBlur).toEqual(next);
	const local = { enabled: true, amount: 11 };
	await hud.persistWebcamBackgroundBlur(local, "preview");
	changed();
	await flush();
	expect(render().webcamBackgroundBlur).toEqual(local);
	expect(savedPreferences).not.toHaveBeenCalled();
});

it("does not let a delayed preview refresh replace a newer take preference", async () => {
	const hud = hooks.render(useRecorderPreferences);
	preferences(stored);
	await flush();
	const earlier = Promise.withResolvers<unknown>();
	const latest = Promise.withResolvers<unknown>();
	const next = { enabled: true, amount: 18 };
	Object.assign(window.electronAPI, {
		getRecordingPreferences: vi
			.fn()
			.mockReturnValueOnce(earlier.promise)
			.mockReturnValueOnce(latest.promise),
	});
	const first = hud.refreshWebcamBackgroundBlur();
	const second = hud.refreshWebcamBackgroundBlur();
	earlier.resolve({ ...stored, webcamBackgroundBlur: { enabled: false, amount: 8 } });
	await first;
	latest.resolve({ ...stored, webcamBackgroundBlur: next });
	await second;
	expect(hooks.render(useRecorderPreferences).webcamBackgroundBlur).toEqual(next);
});
