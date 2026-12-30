import { afterEach, beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
	effects: [] as (() => unknown)[],
	layoutEffects: [] as (() => void | (() => void))[],
	layoutCleanups: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
	...(await original<typeof import("react")>()),
	useMemo: (compute: () => unknown) => compute(),
	useRef: (value: unknown) => ({ current: value }),
	useEffect: (effect: () => unknown) => hooks.effects.push(effect),
	useLayoutEffect: (effect: () => void | (() => void)) => hooks.layoutEffects.push(effect),
	useCallback: (callback: unknown) => callback,
}));
vi.mock("@/components/ui/toast", () => ({
	toast: { warning: vi.fn(), error: vi.fn(), dismiss: vi.fn(), success: vi.fn() },
}));
vi.mock("@/i18n/runtime", () => ({ translate: (_key: string, fallback: string) => fallback }));
vi.mock("../projectPersistence", async (original) => ({
	...(await original<typeof import("../projectPersistence")>()),
	fromFileUrl: (value: string) => value,
	resolveVideoUrl: vi.fn(),
}));

import { toast } from "@/components/ui/toast";
import { useInitialEditorSource } from "./useInitialEditorSource";
import { useProjectLifecycle } from "./useProjectLifecycle";
import { useProjectOpenActions } from "./useProjectOpenActions";

const recoveredProject = {
	version: 1,
	videoPath: "/recordings/old.mp4",
	editor: { wallpaper: "red" },
};
const path = "/projects/recovered.recordly";
beforeEach(() => {
	vi.clearAllMocks();
	hooks.effects = [];
	hooks.layoutEffects = [];
	hooks.layoutCleanups = [];
});
afterEach(() => {
	for (const cleanup of hooks.layoutCleanups) cleanup();
	vi.unstubAllGlobals();
});
function commitLayoutEffects() {
	for (const effect of hooks.layoutEffects.splice(0)) {
		const cleanup = effect();
		if (cleanup) hooks.layoutCleanups.push(cleanup);
	}
}

it.each([
	true,
	false,
])("notifies recovery=%s only after the selected project is applied", async (applied) => {
	const result = { success: true, recovered: true, project: recoveredProject, path };
	vi.stubGlobal("window", {
		electronAPI: { openProjectFileAtPath: vi.fn().mockResolvedValue(result) },
	});
	const apply = vi.fn().mockResolvedValue(applied);
	const closeBrowser = vi.fn();
	const actions = useProjectOpenActions({
		project: { setProjectBrowserOpen: closeBrowser },
		applyLoadedProject: apply,
		hasUnsavedChanges: false,
		refreshProjectLibrary: vi.fn().mockResolvedValue(undefined),
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	commitLayoutEffects();
	await actions.handleOpenProjectFromLibrary(path);
	expect(apply).toHaveBeenCalledWith(recoveredProject, path, { refreshLibrary: false });
	if (applied) {
		expect(closeBrowser).toHaveBeenCalledWith(false);
		expect(toast.warning).toHaveBeenCalledWith("Recovered the previous saved version");
		expect(apply.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(toast.warning).mock.invocationCallOrder[0],
		);
	} else {
		expect(toast.warning).not.toHaveBeenCalled();
		expect(closeBrowser).not.toHaveBeenCalled();
	}
});

it("does not show a recovery warning for a normal project open", async () => {
	vi.stubGlobal("window", {
		electronAPI: {
			openProjectFileAtPath: vi
				.fn()
				.mockResolvedValue({ success: true, project: recoveredProject, path }),
		},
	});
	const actions = useProjectOpenActions({
		project: { setProjectBrowserOpen: vi.fn() },
		applyLoadedProject: vi.fn().mockResolvedValue(true),
		hasUnsavedChanges: false,
		refreshProjectLibrary: vi.fn().mockResolvedValue(undefined),
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	commitLayoutEffects();
	await actions.handleOpenProjectFromLibrary(path);
	expect(toast.warning).not.toHaveBeenCalled();
});

it("keeps Home open until the project is applied and the preview is ready", async () => {
	const applied = Promise.withResolvers<boolean>();
	const preview = Promise.withResolvers<string | null>();
	const showLoading = vi.fn();
	const waitForPreview = vi.fn(() => preview.promise);
	const read = vi.fn().mockResolvedValue({ success: true, project: recoveredProject, path });
	vi.stubGlobal("window", { electronAPI: { openProjectFileAtPath: read } });
	const closeBrowser = vi.fn();
	const apply = vi.fn(() => applied.promise);
	const actions = useProjectOpenActions({
		project: { setProjectBrowserOpen: closeBrowser },
		applyLoadedProject: apply,
		hasUnsavedChanges: false,
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	commitLayoutEffects();

	const opened = actions.handleOpenProjectFromLibrary(path, undefined, {
		showLoading,
		waitForPreview,
	});
	await vi.waitFor(() => expect(apply).toHaveBeenCalled());
	expect(showLoading.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0]);
	expect(closeBrowser).not.toHaveBeenCalled();

	applied.resolve(true);
	await vi.waitFor(() => expect(waitForPreview).toHaveBeenCalled());
	expect(closeBrowser).not.toHaveBeenCalled();
	preview.resolve(null);
	await expect(opened).resolves.toBe(true);
	expect(closeBrowser).toHaveBeenCalledExactlyOnceWith(false);
});

it("reports preview failure without closing Home or blocking the next open", async () => {
	const read = vi.fn().mockResolvedValue({ success: true, project: recoveredProject, path });
	vi.stubGlobal("window", { electronAPI: { openProjectFileAtPath: read } });
	const closeBrowser = vi.fn();
	const actions = useProjectOpenActions({
		project: { setProjectBrowserOpen: closeBrowser },
		applyLoadedProject: vi.fn().mockResolvedValue(true),
		hasUnsavedChanges: false,
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	commitLayoutEffects();

	await expect(
		actions.handleOpenProjectFromLibrary(path, undefined, {
			showLoading: vi.fn(),
			waitForPreview: async () => "Failed to load video: decode error",
		}),
	).resolves.not.toBe(true);
	expect(toast.error).toHaveBeenCalledWith(
		expect.stringContaining("recording couldn’t be played"),
		expect.anything(),
	);
	expect(closeBrowser).not.toHaveBeenCalled();

	await expect(actions.handleOpenProjectFromLibrary(path)).resolves.toBe(true);
	expect(closeBrowser).toHaveBeenCalledExactlyOnceWith(false);
});

it("defers the hidden library refresh until Home is reopened after saving the active project", async () => {
	vi.stubGlobal("window", {
		electronAPI: {
			openProjectFileAtPath: vi.fn().mockResolvedValue({
				success: true,
				project: recoveredProject,
				path,
			}),
		},
	});
	const project = {
		projectBrowserOpen: true,
		videoPath: "/recordings/old.mp4",
		setProjectBrowserOpen: vi.fn((open: boolean) => {
			project.projectBrowserOpen = open;
		}),
		setProjectLibraryLoading: vi.fn(),
	};
	const refreshLibrary = vi.fn().mockResolvedValue(undefined);
	const apply = vi.fn().mockResolvedValue(true);
	const save = vi.fn().mockResolvedValue(true);
	const actions = useProjectOpenActions({
		project,
		videoPlaybackRef: { current: { pause: vi.fn() } },
		setIsPlaying: vi.fn(),
		applyLoadedProject: apply,
		hasUnsavedChanges: false,
		saveProject: save,
		refreshProjectLibrary: refreshLibrary,
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	commitLayoutEffects();
	expect(await actions.handleOpenProjectFromLibrary(path)).toBe(true);
	expect(apply).toHaveBeenCalledWith(recoveredProject, path, { refreshLibrary: false });
	expect(project.setProjectBrowserOpen).toHaveBeenCalledExactlyOnceWith(false);
	expect(refreshLibrary).not.toHaveBeenCalled();

	await actions.handleOpenProjectBrowser();
	expect(project.setProjectBrowserOpen).toHaveBeenLastCalledWith(true);
	expect(refreshLibrary).toHaveBeenCalledTimes(1);
	expect(save.mock.invocationCallOrder[0]).toBeLessThan(
		refreshLibrary.mock.invocationCallOrder[0],
	);
});

it("retains webcam edits on a late sidecar update but resets them for a different camera", () => {
	const videoPath = "/recordings/test.mp4";
	const webcamPath = "/recordings/test-webcam.mp4";
	const previous = {
		sourcePath: webcamPath,
		enabled: false,
		hideAfterMs: 1200,
		visibleRanges: [{ startMs: 200, endMs: 800 }],
	};
	const setWebcam = vi.fn();
	const onRecordingSessionChanged = vi.fn();
	const refreshAudio = vi.fn();
	vi.stubGlobal("window", { electronAPI: { onRecordingSessionChanged } });
	useInitialEditorSource({
		videoSourcePath: videoPath,
		appearance: { webcam: previous, setWebcam },
		timeline: { setSourceAudioFallbackRefreshKey: refreshAudio },
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	hooks.effects[1]();
	const update = onRecordingSessionChanged.mock.calls[0][0];
	update({ videoPath, webcamPath, timeOffsetMs: 40 });
	expect(setWebcam.mock.calls[0][0](previous)).toMatchObject({ ...previous, timeOffsetMs: 40 });
	expect(refreshAudio).toHaveBeenCalledOnce();
	update({ videoPath, webcamPath: "/recordings/replacement.mp4" });
	expect(setWebcam.mock.calls[1][0](previous)).toMatchObject({
		enabled: true,
		hideAfterMs: undefined,
		visibleRanges: undefined,
	});
});

it("hydrates the recovered launch project and reports recovery after application", async () => {
	vi.stubGlobal("window", {
		electronAPI: {
			loadCurrentProjectFile: vi.fn().mockResolvedValue({
				success: true,
				recovered: true,
				project: recoveredProject,
				path,
			}),
		},
	});
	const apply = vi.fn().mockResolvedValue(true);
	const loading = vi.fn();
	useInitialEditorSource({
		project: { setLoading: loading, setError: vi.fn() },
		appearance: { webcam: { sourcePath: null }, setResolvedWebcamVideoUrl: vi.fn() },
		timeline: {},
		smokeConfig: { enabled: false },
		devConfig: {},
		applyLoadedProject: apply,
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	hooks.effects[0]();
	await vi.waitFor(() => expect(loading).toHaveBeenCalledWith(false));
	expect(apply).toHaveBeenCalledWith(recoveredProject, path);
	expect(toast.warning).toHaveBeenCalledWith("Recovered the previous saved version");
});

it.each([
	["Win32", "window", 4],
	["Win32", "screen", undefined],
	["MacIntel", "window", undefined],
] as const)("hydrates the appropriate radius for a new %s %s recording", async (platform, kind, radius) => {
	vi.stubGlobal("navigator", { platform });
	vi.stubGlobal("window", {
		electronAPI: {
			loadCurrentProjectFile: vi.fn().mockResolvedValue({ success: false }),
			getCurrentRecordingSession: vi.fn().mockResolvedValue({
				success: true,
				session: { videoPath: "/recordings/test.mp4", captureSourceKind: kind },
			}),
		},
	});
	const loading = vi.fn();
	const error = vi.fn();
	const setBorderRadius = vi.fn();
	const restoringPreferencesRef = { current: false };
	useInitialEditorSource({
		project: {
			setLoading: loading,
			setError: error,
			setVideoPath: vi.fn(),
			setVideoSourcePath: vi.fn(),
			setCurrentProjectPath: vi.fn(),
			setLastSavedSnapshot: vi.fn(),
		},
		appearance: {
			setBorderRadius,
			setPadding: vi.fn(),
			setWebcam: vi.fn(),
			webcam: { sourcePath: null },
		},
		timeline: {},
		smokeConfig: { enabled: false },
		devConfig: {},
		resetSourceScopedEditorState: vi.fn(),
		applySessionPresentation: vi.fn(),
		restoringPreferencesRef,
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	hooks.effects[0]();
	await vi.waitFor(() => expect(loading).toHaveBeenCalledWith(false));
	expect(error).not.toHaveBeenCalled();
	if (radius === undefined) {
		expect(setBorderRadius).not.toHaveBeenCalled();
		expect(restoringPreferencesRef.current).toBe(false);
	} else {
		expect(setBorderRadius).toHaveBeenCalledExactlyOnceWith(radius);
		expect(restoringPreferencesRef.current).toBe(true);
	}
});

it("leaves renderer state and active transcription untouched when the native session changed", async () => {
	const commitCheckpointMedia = vi.fn(() => false);
	vi.stubGlobal("window", {
		electronAPI: {
			prepareCheckpointMedia: vi.fn(async () => ({
				success: true,
				token: "deferred",
				session: {},
			})),
			commitCheckpointMedia,
		},
	});
	const applySessionPresentation = vi.fn(),
		beforeRestore = vi.fn();
	const lifecycle = useProjectLifecycle({
		project: {},
		appearance: { webcam: {} },
		applySessionPresentation,
	} as unknown as Parameters<typeof useProjectLifecycle>[0]);
	const project = {
		...recoveredProject,
		version: 2,
		editor: {
			clipRegions: [],
			webcam: {
				sourcePath: "/recordings/camera.mp4",
				backgroundBlur: { enabled: true, amount: 17.4 },
			},
		},
	};
	expect(
		await lifecycle.applyLoadedProject(
			project,
			path,
			{ isCurrent: () => true },
			true,
			beforeRestore,
		),
	).toBe(false);
	expect(window.electronAPI.prepareCheckpointMedia).toHaveBeenCalledWith(
		expect.objectContaining({
			webcamPath: "/recordings/camera.mp4",
			webcamBackgroundBlur: { enabled: true, amount: 17 },
		}),
	);
	expect(commitCheckpointMedia).toHaveBeenCalledWith("deferred");
	expect(applySessionPresentation).not.toHaveBeenCalled();
	expect(beforeRestore).not.toHaveBeenCalled();
});

it("starts imported webcam footage with blur off in the editor and session", async () => {
	const setCurrentRecordingSession = vi.fn();
	vi.stubGlobal("window", {
		electronAPI: {
			openVideoFilePicker: async () => ({ success: true, path: "/import.mp4" }),
			setCurrentRecordingSession,
		},
	});
	const webcam = { backgroundBlur: { enabled: true, amount: 16 } };
	const setWebcam = vi.fn();
	const lifecycle = useProjectLifecycle({
		project: {},
		appearance: { webcam, setWebcam },
		currentPersistedEditorState: {},
		currentSourcePath: "/base.mp4",
		t: vi.fn(),
	} as unknown as Parameters<typeof useProjectLifecycle>[0]);
	await lifecycle.handleUploadWebcam();
	expect(setWebcam.mock.calls[0][0](webcam)).toMatchObject({
		sourcePath: "/import.mp4",
		backgroundBlur: { enabled: false, amount: 12 },
	});
	expect(setCurrentRecordingSession.mock.calls[0][0]).toMatchObject({
		webcamPath: "/import.mp4",
		webcamBackgroundBlur: { enabled: false, amount: 12 },
	});
});
