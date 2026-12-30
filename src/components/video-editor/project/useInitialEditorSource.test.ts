import { iosCaptureMetadata as metadata } from "@/shared/__fixtures__/iosCaptureMetadata";
import { afterEach, expect, it, vi } from "vitest";
import { useInitialEditorSource } from "./useInitialEditorSource";
const effects = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("react", async (importOriginal) => ({
	...(await importOriginal<typeof import("react")>()),
	useEffect: (callback: () => unknown) => effects.push(callback),
	useLayoutEffect: (callback: () => unknown) => callback(),
	useRef: (current: unknown) => ({ current }),
}));
afterEach(() => {
	effects.length = 0;
	vi.unstubAllGlobals();
});
function setup(saved = false, importedMediaPath?: string) {
	const api = {
		onRecordingSessionChanged: vi.fn(),
		loadCurrentProjectFile: vi.fn(async () =>
			saved
				? {
						success: true,
						project: {
							editor: { showCursor: true, borderRadius: 12, aspectRatio: "16:9" },
						},
					}
				: { success: false },
		),
		getCurrentRecordingSession: vi.fn(async () => ({
			success: true,
			session: { videoPath: "/source.mov", captureMetadata: metadata },
		})),
		getLocalMediaUrl: vi.fn(async () => ({ success: true, url: "media-url" })),
	};
	vi.stubGlobal("window", { electronAPI: api });
	const project = new Proxy({} as Record<PropertyKey, ReturnType<typeof vi.fn>>, {
		get: (target, key) => {
			if (!target[key]) target[key] = vi.fn();
			return target[key];
		},
	});
	const appearance = {
		autoApplyFreshRecordingAutoZooms: true,
		webcam: { sourcePath: null },
		setPadding: vi.fn(),
		setDeviceDefaults: vi.fn(),
		setBorderRadius: vi.fn(),
		setCropRegion: vi.fn(),
		setWebcam: vi.fn(),
		setResolvedWebcamVideoUrl: vi.fn(),
	};
	const timeline = {
		setSourceAudioFallbackRefreshKey: vi.fn(),
		setCursorTelemetry: vi.fn(),
		setCursorTelemetrySourcePath: vi.fn(),
	};
	const pending = { current: null as string | null };
	const applyLoadedProject = vi.fn(async () => true);
	const presentation = vi.fn();
	const restoringPreferencesRef = { current: false };
	useInitialEditorSource({
		importedMediaPath,
		project,
		appearance,
		timeline,
		smokeConfig: { enabled: false },
		devConfig: {},
		videoSourcePath: null,
		pendingFreshRecordingAutoZoomPathRef: pending,
		applyLoadedProject,
		resetSourceScopedEditorState: vi.fn(),
		applySessionPresentation: presentation,
		restoringPreferencesRef,
	} as unknown as Parameters<typeof useInitialEditorSource>[0]);
	effects[0]();
	effects[1]();
	return {
		project,
		appearance,
		pending,
		api,
		applyLoadedProject,
		presentation,
		restoringPreferencesRef,
	};
}
it("applies fresh mobile defaults once and carries provenance for saving", async () => {
	const s = setup();
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.appearance.setDeviceDefaults).toHaveBeenCalledWith(true);
	expect(s.appearance.setCropRegion).toHaveBeenCalledWith({ x: 0, y: 0, width: 1, height: 1 });
	expect(s.project.setCaptureMetadata).toHaveBeenLastCalledWith(metadata);
	expect(s.pending.current).toBeNull();
	expect(s.presentation).toHaveBeenCalled();
	expect(s.restoringPreferencesRef.current).toBe(true);
	effects[0]();
	expect(s.api.loadCurrentProjectFile).toHaveBeenCalledTimes(1);
});
it("loads saved editor settings before considering fresh-session defaults", async () => {
	const s = setup(true);
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.applyLoadedProject).toHaveBeenCalled();
	expect(s.api.getCurrentRecordingSession).not.toHaveBeenCalled();
	expect(s.appearance.setDeviceDefaults).not.toHaveBeenCalled();
	expect(s.appearance.setCropRegion).not.toHaveBeenCalled();
});
it("imports the selected raw iOS take with its device defaults", async () => {
	const s = setup(false, "/source.mov");
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.project.setCaptureMetadata).toHaveBeenLastCalledWith(metadata);
	expect(s.presentation).toHaveBeenCalledWith(
		expect.objectContaining({ captureMetadata: metadata }),
	);
	expect(s.appearance.setDeviceDefaults).toHaveBeenCalledWith(true);
	expect(s.restoringPreferencesRef.current).toBe(true);
});
it("ignores an active recording unrelated to the requested raw video", async () => {
	const s = setup(false, "/other.mov");
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.project.setCaptureMetadata).toHaveBeenLastCalledWith(undefined);
	expect(s.appearance.setDeviceDefaults).not.toHaveBeenCalled();
});

it("keeps the latest matching iOS webcam while resolving media and before the source rerenders", async () => {
	const s = setup();
	const update = s.api.onRecordingSessionChanged.mock.calls[0][0];
	const session = {
		videoPath: "/source.mov",
		webcamPath: "/source-webcam.mov",
		timeOffsetMs: 90,
		captureMetadata: metadata,
	};
	s.api.getLocalMediaUrl.mockImplementationOnce(async () => {
		update({ ...session, timeOffsetMs: 40 });
		update(session);
		update({ ...session, videoPath: "/unrelated.mov", webcamPath: "/wrong.mov" });
		return { success: true, url: "media-url" };
	});
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.appearance.setWebcam.mock.lastCall?.[0]({})).toMatchObject({
		enabled: true,
		sourcePath: "/source-webcam.mov",
		timeOffsetMs: 90,
		loop: false,
	});
	update({ ...session, timeOffsetMs: 120 });
	expect(s.appearance.setWebcam.mock.lastCall?.[0]({})).toMatchObject({ timeOffsetMs: 120 });
});

it("preserves a webcam removal while the initial iOS session read is in flight", async () => {
	const s = setup();
	const update = s.api.onRecordingSessionChanged.mock.calls[0][0];
	const session = {
		videoPath: "/source.mov",
		webcamPath: "/source-webcam.mov",
		timeOffsetMs: 80,
		captureMetadata: metadata,
	};
	s.api.getCurrentRecordingSession.mockImplementationOnce(async () => {
		update({ ...session, webcamPath: null, timeOffsetMs: 0 });
		return { success: true, session };
	});
	await vi.waitFor(() => expect(s.project.setLoading).toHaveBeenCalledWith(false));
	expect(s.appearance.setWebcam.mock.lastCall?.[0]({})).toMatchObject({
		enabled: false,
		sourcePath: null,
		timeOffsetMs: 0,
	});
});
