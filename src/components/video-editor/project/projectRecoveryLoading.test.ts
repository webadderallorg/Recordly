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

import { iosCaptureMetadata } from "@/shared/__fixtures__/iosCaptureMetadata";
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
	const onRecordingSessionChanged = vi.fn(() => vi.fn());
	const refreshAudio = vi.fn();
	vi.stubGlobal("window", { electronAPI: { onRecordingSessionChanged } });
	useInitialEditorSource({
		videoSourcePath: videoPath,
		project: {},
		appearance: { webcam: previous, setWebcam },
		timeline: { setSourceAudioFallbackRefreshKey: refreshAudio },
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	commitLayoutEffects();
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
			setCaptureMetadata: vi.fn(),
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
		editor: { clipRegions: [] },
		captureMetadata: iosCaptureMetadata,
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
		expect.objectContaining({ captureMetadata: iosCaptureMetadata }),
	);
	expect(commitCheckpointMedia).toHaveBeenCalledWith("deferred");
	expect(applySessionPresentation).not.toHaveBeenCalled();
	expect(beforeRestore).not.toHaveBeenCalled();
});

function mockSetters() {
	return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
		get(target, key: string) {
			if (key === "webcam") return { timeOffsetMs: 0 };
			if (!key.startsWith("set")) return undefined;
			target[key] ??= vi.fn();
			return target[key];
		},
	});
}

it.each([
	"webcam",
	"video",
	"checkpoint",
	"unrelated",
])("keeps only matching recording metadata when opening a project without provenance (%s)", async (mode) => {
	const videoPath = recoveredProject.videoPath;
	const session = {
		videoPath: mode === "unrelated" ? "/other.mov" : videoPath,
		captureMetadata: iosCaptureMetadata,
	};
	const setCurrentRecordingSession = vi.fn().mockResolvedValue({ success: true });
	vi.stubGlobal("window", {
		electronAPI: {
			setCurrentVideoPath: vi.fn().mockResolvedValue({ success: true }),
			getCurrentRecordingSession: vi.fn().mockResolvedValue({ success: true, session }),
			getRecordingCaptureMetadata: vi
				.fn()
				.mockResolvedValue({ success: true, captureMetadata: iosCaptureMetadata }),
			setCurrentRecordingSession,
			prepareCheckpointMedia: vi
				.fn()
				.mockResolvedValue({ success: true, token: "restore", session }),
			commitCheckpointMedia: vi.fn(() => true),
		},
	});
	const project = mockSetters();
	const lifecycle = useProjectLifecycle({
		project,
		appearance: mockSetters(),
		timeline: mockSetters(),
		refs: new Proxy({}, { get: () => ({ current: null }) }),
		restoringPreferencesRef: { current: false },
		videoPlaybackRef: { current: null },
		applySessionPresentation: vi.fn(),
		setIsPlaying: vi.fn(),
		setCurrentTime: vi.fn(),
		setDuration: vi.fn(),
		setAspectRatio: vi.fn(),
		restoreHistory: vi.fn(),
		buildPersistedEditorState: (editor: unknown) => editor,
	} as unknown as Parameters<typeof useProjectLifecycle>[0]);
	const editor = {
		clipRegions: [],
		webcam: { sourcePath: mode === "webcam" ? "/camera.mov" : null },
	};
	expect(
		await lifecycle.applyLoadedProject(
			{ version: 2, videoPath, editor },
			path,
			{ refreshLibrary: false },
			mode === "checkpoint",
		),
	).toBe(true);
	const expected = mode === "unrelated" ? undefined : iosCaptureMetadata;
	expect(project.setCaptureMetadata).toHaveBeenCalledWith(expected);
	if (mode !== "checkpoint")
		expect(project.setLastSavedSnapshot.mock.calls[0][0].captureMetadata).toEqual(expected);
	if (mode === "webcam")
		expect(setCurrentRecordingSession.mock.calls[0][0].captureMetadata).toEqual(expected);
});

it("restores iOS defaults after clearing the previous source on a raw media import", async () => {
	const videoPath = "/recordings/take.mov";
	vi.stubGlobal("window", {
		electronAPI: {
			openVideoFilePicker: vi.fn().mockResolvedValue({ success: true, path: videoPath }),
			setCurrentVideoPath: vi.fn().mockResolvedValue({ success: true }),
			getCurrentRecordingSession: vi.fn().mockResolvedValue({
				success: true,
				session: {
					videoPath,
					captureMetadata: iosCaptureMetadata,
					webcamPath: "/recordings/take-webcam.webm",
					timeOffsetMs: 65,
				},
			}),
		},
	});
	const project = mockSetters();
	const appearance = mockSetters();
	const applySessionPresentation = vi.fn();
	const reset = vi.fn(() => project.setCaptureMetadata(undefined));
	const actions = useProjectOpenActions({
		project,
		appearance,
		timeline: mockSetters(),
		restoringPreferencesRef: { current: false },
		applySessionPresentation,
		resetSourceScopedEditorState: reset,
		videoPlaybackRef: { current: null },
		setIsPlaying: vi.fn(),
		setCurrentTime: vi.fn(),
		setDuration: vi.fn(),
		refreshProjectLibrary: vi.fn(),
	} as unknown as Parameters<typeof useProjectOpenActions>[0]);
	await actions.handleImportMediaOrProject();
	expect(reset).toHaveBeenCalledOnce();
	expect(project.setCaptureMetadata).toHaveBeenLastCalledWith(iosCaptureMetadata);
	expect(appearance.setDeviceDefaults).toHaveBeenCalledWith(true);
	expect(appearance.setWebcam.mock.lastCall?.[0]({})).toMatchObject({
		enabled: true,
		sourcePath: "/recordings/take-webcam.webm",
		timeOffsetMs: 65,
		loop: false,
	});
	expect(applySessionPresentation).toHaveBeenCalledWith(
		expect.objectContaining({ captureMetadata: iosCaptureMetadata }),
	);
});

function subscribeToDeviceTake(openedSavedProject = false) {
	const videoPath = "/recordings/device.mov";
	const session = {
		videoPath,
		webcamPath: "/recordings/device-webcam.mov",
		timeOffsetMs: 73,
		captureMetadata: iosCaptureMetadata,
	};
	const getCurrentRecordingSession = vi.fn().mockResolvedValue({ success: true, session });
	const unsubscribe = vi.fn();
	const onRecordingSessionChanged = vi.fn(() => unsubscribe);
	vi.stubGlobal("window", {
		electronAPI: { getCurrentRecordingSession, onRecordingSessionChanged },
	});
	const setWebcam = vi.fn();
	useInitialEditorSource({
		videoSourcePath: videoPath,
		project: { captureMetadata: iosCaptureMetadata, openedSavedProject },
		appearance: { webcam: { sourcePath: null }, setWebcam },
		timeline: { setSourceAudioFallbackRefreshKey: vi.fn() },
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	commitLayoutEffects();
	return {
		session,
		getCurrentRecordingSession,
		onRecordingSessionChanged,
		setWebcam,
		unsubscribe,
	};
}

it("recovers the phone camera published before the editor subscribed to the loaded path", async () => {
	const s = subscribeToDeviceTake();
	await vi.waitFor(() => expect(s.setWebcam).toHaveBeenCalledOnce(), { timeout: 300 });
	expect(s.onRecordingSessionChanged.mock.invocationCallOrder[0]).toBeLessThan(
		s.getCurrentRecordingSession.mock.invocationCallOrder[0],
	);
	expect(s.setWebcam.mock.calls[0][0]({ sourcePath: null })).toMatchObject({
		enabled: true,
		sourcePath: s.session.webcamPath,
		timeOffsetMs: 73,
		loop: false,
	});
	const upload = { sourcePath: "/uploaded-video.mp4" };
	expect(s.setWebcam.mock.calls[0][0](upload)).toBe(upload);
});

it("keeps an explicit camera selection when a phone remux completes", () => {
	const s = subscribeToDeviceTake();
	s.onRecordingSessionChanged.mock.calls[0][0](s.session);
	const selection = { sourcePath: "/chosen-camera.mp4" };
	expect(s.setWebcam.mock.calls[0][0](selection)).toBe(selection);
});

it("ignores an outdated phone camera read when a newer session update arrives", async () => {
	const s = subscribeToDeviceTake();
	const update = s.onRecordingSessionChanged.mock.calls[0][0];
	update({ ...s.session, webcamPath: null, timeOffsetMs: 0 });
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(s.setWebcam).toHaveBeenCalledOnce();
	expect(s.setWebcam.mock.calls[0][0]({})).toMatchObject({ enabled: false, sourcePath: null });
});

it("discards the pending phone webcam read after the editor leaves that take", async () => {
	const s = subscribeToDeviceTake();
	for (const cleanup of hooks.layoutCleanups.splice(0)) cleanup();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(s.unsubscribe).toHaveBeenCalledOnce();
	expect(s.setWebcam).not.toHaveBeenCalled();
});

it("keeps saved webcam choices instead of rehydrating a raw camera", () => {
	const s = subscribeToDeviceTake(true);
	s.onRecordingSessionChanged.mock.calls[0][0](s.session);
	expect(s.setWebcam).not.toHaveBeenCalled();
	expect(s.onRecordingSessionChanged).toHaveBeenCalledOnce();
	expect(s.getCurrentRecordingSession).not.toHaveBeenCalled();
});
