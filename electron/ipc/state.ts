import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type {
	CursorInteractionType,
	CursorTelemetryPoint,
	CursorVisualType,
	NativeCaptureDiagnostics,
	RecordingSessionData,
	SelectedSource,
	SystemCursorAsset,
	TypingTelemetryPoint,
	WindowBounds,
} from "./types";

// ── Source selection ──────────────────────────────────────────────────────────
export let selectedSource: SelectedSource | null = null;

// ── Project / video state ─────────────────────────────────────────────────────
// Changes whenever a different editor project/recording context becomes active.
// Async saves use this to avoid adopting results into a newer session.
export let currentProjectContextVersion = 0;
export let currentProjectPath: string | null = null;
export let currentVideoPath: string | null = null;
export let currentRecordingSession: RecordingSessionData | null = null;

// ── Security: approved read paths ─────────────────────────────────────────────
export const approvedLocalReadPaths = new Set<string>();

// ── Native macOS capture ──────────────────────────────────────────────────────
export let nativeScreenRecordingActive = false;
export let nativeCaptureProcess: ChildProcessWithoutNullStreams | null = null;
export let nativeCaptureOutputBuffer = "";
export let nativeCaptureTargetPath: string | null = null;
export let nativeCaptureStopRequested = false;
export let nativeCaptureSystemAudioPath: string | null = null;
export let nativeCaptureMicrophonePath: string | null = null;
export let nativeCapturePaused = false;

// ── Native cursor monitor ─────────────────────────────────────────────────────
export let nativeCursorMonitorProcess: ChildProcessWithoutNullStreams | null = null;
export let nativeCursorMonitorOutputBuffer = "";

// ── Windows native capture ────────────────────────────────────────────────────
export let windowsCaptureProcess: ChildProcessWithoutNullStreams | null = null;
export let windowsCaptureOutputBuffer = "";
export let windowsCaptureTargetPath: string | null = null;
/** Actual helper output, retained independently of its final stdout marker. */
export let windowsCaptureTempPath: string | null = null;
export let windowsNativeCaptureActive = false;
export let windowsWindowCaptureSize: {
	sourceId: string;
	width: number;
	height: number;
	physicalOrigin?: { x: number; y: number };
} | null = null;
export let windowsCaptureStopRequested = false;
export let windowsCapturePaused = false;
export let windowsSystemAudioPath: string | null = null;
export let windowsMicAudioPath: string | null = null;
export let windowsOrphanedMicAudioPath: string | null = null;
export let windowsPendingVideoPath: string | null = null;

// ── Diagnostics ───────────────────────────────────────────────────────────────
export let lastNativeCaptureDiagnostics: NativeCaptureDiagnostics | null = null;

// ── FFmpeg capture ────────────────────────────────────────────────────────────
export let ffmpegScreenRecordingActive = false;
export let ffmpegCaptureProcess: ChildProcessWithoutNullStreams | null = null;
export let ffmpegCaptureOutputBuffer = "";
export let ffmpegCaptureTargetPath: string | null = null;

// ── Recordings directory ──────────────────────────────────────────────────────
export let customRecordingsDir: string | null = null;
export let recordingsDirLoaded = false;

// ── System cursor assets cache ────────────────────────────────────────────────
export let cachedSystemCursorAssets: Record<string, SystemCursorAsset> | null = null;
export let cachedSystemCursorAssetsSourceMtimeMs: number | null = null;

// ── Countdown ─────────────────────────────────────────────────────────────────
export let countdownTimer: ReturnType<typeof setInterval> | null = null;
export let countdownCancelled = false;
export let countdownInProgress = false;
export let countdownRemaining: number | null = null;

// ── Cursor visual type ────────────────────────────────────────────────────────
export let currentCursorVisualType: CursorVisualType | undefined = undefined;

// ── Cursor telemetry ──────────────────────────────────────────────────────────
export let cursorCaptureInterval: NodeJS.Timeout | null = null;
export let cursorCaptureStartTimeMs = 0;
export let cursorCaptureAccumulatedPausedMs = 0;
export let cursorCapturePauseStartedAtMs: number | null = null;
export let activeCursorSamples: CursorTelemetryPoint[] = [];
export let pendingCursorSamples: CursorTelemetryPoint[] = [];
export let isCursorCaptureActive = false;
export let interactionCaptureCleanup: (() => void) | null = null;
export let hasLoggedInteractionHookFailure = false;
export let lastLeftClick: { timeMs: number; cx: number; cy: number } | null = null;
/**
 * The latest Linux pointer position from the interaction capture: uiohook
 * reports the X root window in physical pixels, Hyprland reports DIP.
 */
export type LinuxCursorScreenPoint = {
	x: number;
	y: number;
	space: "x11-root" | "dip";
	updatedAt: number;
};
export let linuxCursorScreenPoint: LinuxCursorScreenPoint | null = null;
export type TrackedWindowBounds = WindowBounds & { physicalOrigin?: Pick<WindowBounds, "x" | "y"> };
export let selectedWindowBounds: TrackedWindowBounds | null = null;
export let windowBoundsCaptureInterval: NodeJS.Timeout | null = null;

// ── Typing telemetry (auto-zoom-on-typing) ────────────────────────────────────
// Parallel to the cursor telemetry above and sharing its capture clock and
// pause gates, so a paused recording records no keystrokes either.
export let activeTypingSamples: TypingTelemetryPoint[] = [];
export let pendingTypingSamples: TypingTelemetryPoint[] = [];
export let isTypingCaptureActive = false;

// ── Native macOS window source cache ─────────────────────────────────────────
export let cachedNativeMacWindowSources: import("./types").NativeMacWindowSource[] | null = null;
export let cachedNativeMacWindowSourcesAtMs = 0;

// ── Native video export ───────────────────────────────────────────────────────
export let cachedNativeVideoEncoder: {
	ffmpegPath: string;
	encodingMode: string;
	encoderName: string;
	width: number;
	height: number;
} | null = null;

// ── Native helper migration ───────────────────────────────────────────────────
export let nativeHelperMigrationPromise: Promise<void> | null = null;

// ── Cursor interaction capture types ─────────────────────────────────────────
export type { CursorInteractionType, CursorTelemetryPoint };

// ── Setters (for modules that need to reassign exported lets) ─────────────────
// TypeScript exported `let` can be reassigned by the owning module but importers
// cannot assign to them directly. Provide simple setters for cross-module writes.

// Bind the HUD picker result to one recording startup. The next picker
// request cannot redirect an active reader.
let pendingPortal: { owner: number; display: string | null; ready: boolean } | null = null;
export let portalMonitorActive = false;
export function reservePortalPicker(owner: number) {
	pendingPortal = { owner, display: null, ready: false };
}
export function beginPortalPicker(owner: number) {
	if (pendingPortal?.owner !== owner) return;
	// Two successful requests in one reservation cannot be distinguished
	// at recorder startup. Never redirect telemetry to the later request.
	if (pendingPortal.ready) {
		pendingPortal = null;
		return;
	}
	const request = { owner, display: null as string | null, ready: false };
	pendingPortal = request;
	return (display: string | null) => {
		if (pendingPortal === request) {
			request.display = display;
			request.ready = true;
		}
	};
}
/** `display` is the monitor the shared frame matches, or null for a window. */
export function consumePortalPicker(owner: number, display: string | null) {
	const request = pendingPortal;
	pendingPortal = null;
	portalMonitorActive = Boolean(
		display &&
			request?.ready &&
			request.owner === owner &&
			// The picker (or the user, when asked) names the monitor; the frame
			// must agree, or the share was a window.
			request.display === display,
	);
	portalDisplayId = portalMonitorActive ? display : null;
}
export function clearPortalPicker() {
	pendingPortal = null;
	portalMonitorActive = false;
	portalDisplayId = null;
}
export let portalDisplayId: string | null = null;
export function setSelectedSource(v: SelectedSource | null) {
	portalMonitorActive = false;
	portalDisplayId = null;
	selectedSource = v;
}
// A blocked recording handoff leaves the previous editor alive. Only that
// frame may save back to its old file, never the incoming recording.
let retainedEditor: { frame: Electron.WebFrameMain; path: string } | undefined;
export function retainEditorSavePath(frame: Electron.WebFrameMain, path: string) {
	retainedEditor = { frame, path };
}
export function anotherEditorRetainedProject(frame: Electron.WebFrameMain | null) {
	return Boolean(
		retainedEditor && !retainedEditor.frame.detached && retainedEditor.frame !== frame,
	);
}
export function canSaveRetainedProject(frame: Electron.WebFrameMain | null, path: string) {
	return Boolean(frame && retainedEditor?.frame === frame && retainedEditor.path === path);
}
export function setCurrentProjectPath(v: string | null) {
	if (v && v !== retainedEditor?.path) retainedEditor = undefined;
	if (currentProjectPath !== v) currentProjectContextVersion++;
	currentProjectPath = v;
}
export function setCurrentVideoPath(v: string | null) {
	// Setting a source starts a load even when another project uses the same video.
	// Invalidate pending saves before that load performs any asynchronous work.
	currentProjectContextVersion++;
	currentVideoPath = v;
}
export function setCurrentRecordingSession(v: RecordingSessionData | null, supplemental = false) {
	// Updating a sidecar for the current video does not start a project load.
	if (currentRecordingSession !== v && !(supplemental && v && v.videoPath === currentVideoPath))
		currentProjectContextVersion++;
	currentRecordingSession = v;
}

export function setNativeScreenRecordingActive(v: boolean) {
	nativeScreenRecordingActive = v;
}
export function setNativeCaptureProcess(v: ChildProcessWithoutNullStreams | null) {
	nativeCaptureProcess = v;
}
export function setNativeCaptureOutputBuffer(v: string) {
	nativeCaptureOutputBuffer = v;
}
export function setNativeCaptureTargetPath(v: string | null) {
	nativeCaptureTargetPath = v;
}
export function setNativeCaptureStopRequested(v: boolean) {
	nativeCaptureStopRequested = v;
}
export function setNativeCaptureSystemAudioPath(v: string | null) {
	nativeCaptureSystemAudioPath = v;
}
export function setNativeCaptureMicrophonePath(v: string | null) {
	nativeCaptureMicrophonePath = v;
}
export function setNativeCapturePaused(v: boolean) {
	nativeCapturePaused = v;
}

export function setNativeCursorMonitorProcess(v: ChildProcessWithoutNullStreams | null) {
	nativeCursorMonitorProcess = v;
}
export function setNativeCursorMonitorOutputBuffer(v: string) {
	nativeCursorMonitorOutputBuffer = v;
}

export function setWindowsCaptureProcess(v: ChildProcessWithoutNullStreams | null) {
	windowsCaptureProcess = v;
}
export function setWindowsCaptureOutputBuffer(v: string) {
	windowsCaptureOutputBuffer = v;
}
export function setWindowsCaptureTargetPath(v: string | null) {
	windowsCaptureTargetPath = v;
}
export function setWindowsCaptureTempPath(v: string | null) {
	windowsCaptureTempPath = v;
}
export function setWindowsNativeCaptureActive(v: boolean) {
	windowsNativeCaptureActive = v;
	if (!v) windowsWindowCaptureSize = null;
}
export function setWindowsWindowCaptureSize(size: typeof windowsWindowCaptureSize) {
	windowsWindowCaptureSize = size;
}
export function setWindowsCaptureStopRequested(v: boolean) {
	windowsCaptureStopRequested = v;
}
export function setWindowsCapturePaused(v: boolean) {
	windowsCapturePaused = v;
}
export function setWindowsSystemAudioPath(v: string | null) {
	windowsSystemAudioPath = v;
}
export function setWindowsMicAudioPath(v: string | null) {
	windowsMicAudioPath = v;
}
export function setWindowsOrphanedMicAudioPath(v: string | null) {
	windowsOrphanedMicAudioPath = v;
}
export function setWindowsPendingVideoPath(v: string | null) {
	windowsPendingVideoPath = v;
}

export function setLastNativeCaptureDiagnostics(v: NativeCaptureDiagnostics | null) {
	lastNativeCaptureDiagnostics = v;
}

export function setFfmpegScreenRecordingActive(v: boolean) {
	ffmpegScreenRecordingActive = v;
}
export function setFfmpegCaptureProcess(v: ChildProcessWithoutNullStreams | null) {
	ffmpegCaptureProcess = v;
}
export function setFfmpegCaptureOutputBuffer(v: string) {
	ffmpegCaptureOutputBuffer = v;
}
export function setFfmpegCaptureTargetPath(v: string | null) {
	ffmpegCaptureTargetPath = v;
}

export function setCustomRecordingsDir(v: string | null) {
	customRecordingsDir = v;
}
export function setRecordingsDirLoaded(v: boolean) {
	recordingsDirLoaded = v;
}

export function setCachedSystemCursorAssets(v: Record<string, SystemCursorAsset> | null) {
	cachedSystemCursorAssets = v;
}
export function setCachedSystemCursorAssetsSourceMtimeMs(v: number | null) {
	cachedSystemCursorAssetsSourceMtimeMs = v;
}

export function setCountdownTimer(v: ReturnType<typeof setInterval> | null) {
	countdownTimer = v;
}
export function setCountdownCancelled(v: boolean) {
	countdownCancelled = v;
}
export function setCountdownInProgress(v: boolean) {
	countdownInProgress = v;
}
export function setCountdownRemaining(v: number | null) {
	countdownRemaining = v;
}

export function setCurrentCursorVisualType(v: CursorVisualType | undefined) {
	currentCursorVisualType = v;
}

export function setCursorCaptureInterval(v: NodeJS.Timeout | null) {
	cursorCaptureInterval = v;
}
export function setCursorCaptureStartTimeMs(v: number) {
	cursorCaptureStartTimeMs = v;
}
export function setCursorCaptureAccumulatedPausedMs(v: number) {
	cursorCaptureAccumulatedPausedMs = v;
}
export function setCursorCapturePauseStartedAtMs(v: number | null) {
	cursorCapturePauseStartedAtMs = v;
}
export function setActiveCursorSamples(v: CursorTelemetryPoint[]) {
	activeCursorSamples = v;
}
export function setPendingCursorSamples(v: CursorTelemetryPoint[]) {
	pendingCursorSamples = v;
}
export function setIsCursorCaptureActive(v: boolean) {
	isCursorCaptureActive = v;
}
export function setActiveTypingSamples(v: TypingTelemetryPoint[]) {
	activeTypingSamples = v;
}
export function setPendingTypingSamples(v: TypingTelemetryPoint[]) {
	pendingTypingSamples = v;
}
export function setIsTypingCaptureActive(v: boolean) {
	isTypingCaptureActive = v;
}
export function setInteractionCaptureCleanup(v: (() => void) | null) {
	interactionCaptureCleanup = v;
}
export function setHasLoggedInteractionHookFailure(v: boolean) {
	hasLoggedInteractionHookFailure = v;
}
export function setLastLeftClick(v: { timeMs: number; cx: number; cy: number } | null) {
	lastLeftClick = v;
}
export function setLinuxCursorScreenPoint(v: LinuxCursorScreenPoint | null) {
	linuxCursorScreenPoint = v;
}
export function setSelectedWindowBounds(v: TrackedWindowBounds | null) {
	selectedWindowBounds = v;
}
export function setWindowBoundsCaptureInterval(v: NodeJS.Timeout | null) {
	windowBoundsCaptureInterval = v;
}

export function setCachedNativeMacWindowSources(
	v: import("./types").NativeMacWindowSource[] | null,
) {
	cachedNativeMacWindowSources = v;
}
export function setCachedNativeMacWindowSourcesAtMs(v: number) {
	cachedNativeMacWindowSourcesAtMs = v;
}

export function setCachedNativeVideoEncoder(v: typeof cachedNativeVideoEncoder) {
	cachedNativeVideoEncoder = v;
}

export function setNativeHelperMigrationPromise(v: Promise<void> | null) {
	nativeHelperMigrationPromise = v;
}
