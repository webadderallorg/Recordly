import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, type IpcMainEvent, ipcMain, type WebContents } from "electron";
import {
	getHudCaptureExcludedProcessIds,
	shouldProtectHudCapture,
	supportsHudCaptureProtection,
} from "../src/lib/hudCaptureProtection";
import { USER_DATA_PATH } from "./appPaths";
import { registerDesktopPresenceWindow } from "./desktopPresence";
import { getDockIconInWindow } from "./dockIcon";
import { resolveEditorStartupView } from "./editorStartupView";
import { isHudInEditorMode } from "./hudEditorMode";
import {
	getHudOverlayWindowBounds,
	getX11HudRecordingShape,
	type HudOverlayRegion,
	type HudOverlayWorkArea,
	isHudPositionOnDisplays,
	resizeHudOverlayFallbackBounds,
	shouldExpandHudOverlayFallback,
	X11_HUD_FULL_SHAPE,
} from "./hudOverlayBounds";
import {
	getHudOverlayTaskbarOptions,
	setTeleprompterFocus,
	supportsResizableHudOverlay,
	supportsX11HudWindowDrag,
} from "./hudOverlayWindowOptions";
import { startHudPointerRecovery } from "./hudPointerRecovery";
import { sendNativeHudCaptureExclusions } from "./ipc/recording/nativeCaptureCommand";
import {
	recordAppProcessDiagnostic,
	startMainDiagnosticOperation,
} from "./ipc/register/exportDiagnostics";
import { preloadMissingPermissionAccessories } from "./ipc/register/permissionAccessory";
import {
	currentProjectPath,
	currentRecordingSession,
	currentVideoPath,
	nativeCaptureProcess,
} from "./ipc/state";
import type { CaptureArea } from "./ipc/types";
import { confirmWindowsDisplayAffinity } from "./ipc/windowsDisplayAffinity";
import { nativeT } from "./nativeI18n";
import { startOnboardingIntro } from "./onboardingIntro";
import { permissionAccessoryWindowOwners } from "./permissionAccessoryWindowOwner";
import { recordingEditorLoading } from "./recordingEditorLoading";
import { createRecordingHudHandoff } from "./recordingEditorNavigation";
import { outsideRecordingRects, recordingDisplayDimmerIntensity } from "./recordingFocus";
import { getPackagedRendererBaseUrl } from "./rendererServer";

const electronWindowsDir = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);

const APP_ROOT = path.join(electronWindowsDir, "..");
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
const RENDERER_DIST = path.join(APP_ROOT, "dist");
const WINDOW_ICON_FILENAME =
	process.platform === "darwin" ? "recordlymac-512.png" : "recordly-512.png";
// Resolved here rather than from VITE_PUBLIC: main.ts sets that only after this
// module loads, so dev would otherwise read stale icons from an old dist build.
const WINDOW_ICON_PATH = path.join(
	VITE_DEV_SERVER_URL ? path.join(APP_ROOT, "public") : RENDERER_DIST,
	"app-icons",
	WINDOW_ICON_FILENAME,
);

let hudOverlayWindow: BrowserWindow | null = null;
let x11HudDraggedBounds: HudOverlayWorkArea | undefined;
let x11HudRecordingShapeKey = "";
let hiddenHud: { window: BrowserWindow; restoreOnActivation: boolean } | null = null;
let hudOverlayHiddenFromCapture = true;
let hudOverlayCaptureProtectionLoaded = false;
let hudOverlayFallbackExpanded = false;
let hudOverlayIgnoringMouse = true;
let hudOverlaySourceSelectionActive = false;
let hudOverlayMouseReassertTimer: NodeJS.Timeout | null = null;
let hudOverlayRecordingActive = false;
let hudCaptureStarting = false;
let hudOverlayTeleprompterActive = false;
let hudOverlayWebcamPreviewVisible = false;
let hudOverlayInteractiveBounds: Array<{
	left: number;
	top: number;
	right: number;
	bottom: number;
	shape?: "ellipse";
}> | null = null;
let countdownWindow: BrowserWindow | null = null;
let capturePickerWindows: BrowserWindow[] = [];
let areaRecordingBorderWindow: BrowserWindow | null = null;
let recordingFocusWindows: {
	window: BrowserWindow;
	bounds: CaptureArea;
	shapeKey: string | undefined;
	intensity: number;
}[] = [];
let updateToastWindow: BrowserWindow | null = null;
let onboardingWindow: BrowserWindow | null = null;
const fadingOnboardingWindows = new Set<BrowserWindow>();
let releaseOnboardingExclusivity: (() => void) | undefined;
let startupOnboarding: { window: BrowserWindow; waiting: boolean } | undefined;
let onboardingIntroWindow: BrowserWindow | null = null;
let onboardingIntroReplayWindow: BrowserWindow | null = null;
let hudWasVisibleBeforeUpdateToast = false;

const HUD_OVERLAY_SETTINGS_FILE = path.join(USER_DATA_PATH, "hud-overlay-settings.json");
const HUD_EDGE_MARGIN_DIP = 16;
const UPDATE_TOAST_WIDTH = 420;
const UPDATE_TOAST_HEIGHT = 236;
/** Shows a capture picker that never reported ready. */
const CAPTURE_PICKER_READY_TIMEOUT_MS = 1500;

// Synchronous and metadata-only so the HTML boot shell matches its destination,
// including reloads of a Home window after a fresh recording finishes.
ipcMain.on("get-editor-startup-view", (event) => {
	event.returnValue = recordingEditorLoading.active
		? "editor"
		: resolveEditorStartupView({
				projectPath: currentProjectPath,
				videoPath: currentVideoPath,
				recordingVideoPath: currentRecordingSession?.videoPath,
				devInput: process.env.RECORDLY_DEV_OPEN_RECORDING_INPUT,
				smokeExport: process.env.RECORDLY_SMOKE_EXPORT === "1",
			});
});

function getEditorWindowQuery(): Record<string, string> {
	const query: Record<string, string> = {
		windowType: "editor",
	};

	if (process.env.RECORDLY_DEV_OPEN_RECORDING_INPUT) {
		query.devOpenInput = process.env.RECORDLY_DEV_OPEN_RECORDING_INPUT;
	}
	if (process.env.RECORDLY_DEV_OPEN_RECORDING_WEBCAM) {
		query.devOpenWebcam = process.env.RECORDLY_DEV_OPEN_RECORDING_WEBCAM;
	}

	if (process.env.RECORDLY_SMOKE_EXPORT === "1") {
		query.smokeExport = "1";
		if (process.env.RECORDLY_SMOKE_EXPORT_INPUT) {
			query.smokeInput = process.env.RECORDLY_SMOKE_EXPORT_INPUT;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_OUTPUT) {
			query.smokeOutput = process.env.RECORDLY_SMOKE_EXPORT_OUTPUT;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_USE_NATIVE === "1") {
			query.smokeUseNativeExport = "1";
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_ENCODING_MODE) {
			query.smokeEncodingMode = process.env.RECORDLY_SMOKE_EXPORT_ENCODING_MODE;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_SHADOW_INTENSITY) {
			query.smokeShadowIntensity = process.env.RECORDLY_SMOKE_EXPORT_SHADOW_INTENSITY;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_INPUT) {
			query.smokeWebcamInput = process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_INPUT;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_SHADOW) {
			query.smokeWebcamShadow = process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_SHADOW;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_SIZE) {
			query.smokeWebcamSize = process.env.RECORDLY_SMOKE_EXPORT_WEBCAM_SIZE;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_PIPELINE) {
			query.smokePipelineModel = process.env.RECORDLY_SMOKE_EXPORT_PIPELINE;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_BACKEND) {
			query.smokeBackendPreference = process.env.RECORDLY_SMOKE_EXPORT_BACKEND;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_RENDER_BACKEND) {
			query.smokeRenderBackend = process.env.RECORDLY_SMOKE_EXPORT_RENDER_BACKEND;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_MAX_ENCODE_QUEUE) {
			query.smokeMaxEncodeQueue = process.env.RECORDLY_SMOKE_EXPORT_MAX_ENCODE_QUEUE;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_MAX_DECODE_QUEUE) {
			query.smokeMaxDecodeQueue = process.env.RECORDLY_SMOKE_EXPORT_MAX_DECODE_QUEUE;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_MAX_PENDING_FRAMES) {
			query.smokeMaxPendingFrames = process.env.RECORDLY_SMOKE_EXPORT_MAX_PENDING_FRAMES;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_PROJECT) {
			query.smokeProject = process.env.RECORDLY_SMOKE_EXPORT_PROJECT;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_QUALITY) {
			query.smokeQuality = process.env.RECORDLY_SMOKE_EXPORT_QUALITY;
		}
		if (process.env.RECORDLY_SMOKE_EXPORT_FPS) {
			query.smokeFps = process.env.RECORDLY_SMOKE_EXPORT_FPS;
		}
	}

	return query;
}

export function isHudOverlayMousePassthroughSupported(): boolean {
	return process.platform !== "linux";
}

function loadHudOverlayCaptureProtectionSetting(): boolean {
	if (hudOverlayCaptureProtectionLoaded) {
		return hudOverlayHiddenFromCapture;
	}

	hudOverlayCaptureProtectionLoaded = true;

	try {
		if (!fs.existsSync(HUD_OVERLAY_SETTINGS_FILE)) {
			return hudOverlayHiddenFromCapture;
		}

		const raw = fs.readFileSync(HUD_OVERLAY_SETTINGS_FILE, "utf-8");
		const parsed = JSON.parse(raw) as { hiddenFromCapture?: unknown };
		if (typeof parsed.hiddenFromCapture === "boolean") {
			hudOverlayHiddenFromCapture = parsed.hiddenFromCapture;
		}
	} catch {
		// Ignore settings read failures and fall back to defaults.
	}

	return hudOverlayHiddenFromCapture;
}

export function getHudOverlayCaptureProtectionEnabled(): boolean {
	return loadHudOverlayCaptureProtectionSetting() || hudOverlayTeleprompterActive;
}

function applyHudOverlayCaptureProtectionToWindow(hud: BrowserWindow, enabled: boolean): boolean {
	if (!supportsHudCaptureProtection(process.platform)) return false;
	try {
		// Keep the ordinary idle HUD visible, but protect scripts as soon as they appear.
		hud.setContentProtection(shouldProtectHudWindow(enabled));
		return true;
	} catch (error) {
		console.warn("Failed to apply HUD capture protection:", error);
		return false;
	}
}

function shouldProtectHudWindow(enabled: boolean) {
	return (
		hudOverlayTeleprompterActive ||
		shouldProtectHudCapture(enabled, hudOverlayRecordingActive, hudCaptureStarting)
	);
}

export function beginHudCaptureProtection(): void {
	// Native and browser capture can both start before recording-state-changed.
	// These dismissed windows only exist to finish fading out their soundtrack.
	for (const win of fadingOnboardingWindows) {
		if (!win.isDestroyed()) win.destroy();
	}
	hudCaptureStarting = true;
	reassertHudOverlayCaptureProtection();
}
ipcMain.handle("finish-recording-startup", () => {
	hudCaptureStarting = false;
	reassertHudOverlayCaptureProtection();
});

export function reassertHudOverlayCaptureProtection(): boolean {
	const enabled = getHudOverlayCaptureProtectionEnabled();
	const hud = getHudOverlayWindow();
	return hud !== null && applyHudOverlayCaptureProtectionToWindow(hud, enabled);
}

function persistHudOverlayCaptureProtectionSetting(enabled: boolean): void {
	try {
		fs.writeFileSync(
			HUD_OVERLAY_SETTINGS_FILE,
			JSON.stringify({ hiddenFromCapture: enabled }, null, 2),
			"utf-8",
		);
	} catch {
		// Ignore settings write failures and keep runtime state working.
	}
}

function getScreen() {
	if (!app.isReady()) {
		throw new Error(
			"getScreen() called before app is ready. Ensure all screen access happens after app.whenReady().",
		);
	}
	return nodeRequire("electron").screen as typeof import("electron").screen;
}

function getHudOverlayDisplay() {
	const hudWindow = getHudOverlayWindow();
	if (hudWindow) {
		return getScreen().getDisplayMatching(hudWindow.getBounds());
	}
	return getScreen().getPrimaryDisplay();
}

function getHudOverlayBounds() {
	const { workArea } = getHudOverlayDisplay();
	const fallbackExpanded = shouldExpandHudOverlayFallback({
		fallbackExpanded: hudOverlayFallbackExpanded,
		recordingActive: hudOverlayRecordingActive,
		webcamPreviewVisible: hudOverlayWebcamPreviewVisible,
	});
	return getHudOverlayWindowBounds(
		workArea,
		isHudOverlayMousePassthroughSupported(),
		fallbackExpanded,
		x11HudDraggedBounds,
	);
}

function applyHudOverlayBounds() {
	if (!hudOverlayWindow || hudOverlayWindow.isDestroyed()) {
		return;
	}
	if (isHudOverlayResizable()) {
		// Wayland clients cannot shift (x, y) upward to keep the bottom-aligned bar
		// anchored across height changes; preserve the user/compositor size unless it
		// exceeds the current work area.
		const { workArea } = getHudOverlayDisplay();
		const current = hudOverlayWindow.getBounds();
		const clampedWidth = Math.min(current.width, workArea.width);
		const clampedHeight = Math.min(current.height, workArea.height);
		if (clampedWidth !== current.width || clampedHeight !== current.height) {
			hudOverlayWindow.setSize(clampedWidth, clampedHeight, false);
		}
	} else {
		hudOverlayWindow.setBounds(getHudOverlayBounds(), false);
	}

	positionUpdateToastWindow();
	if (!hudOverlayWindow.isVisible()) {
		return;
	}
	hudOverlayWindow.moveTop();
}

function getUpdateToastBounds() {
	const hudWindow = getHudOverlayWindow();
	if (hudWindow) {
		const hudBounds = hudWindow.getBounds();
		const display = getScreen().getDisplayMatching(hudBounds);
		const { workArea } = display;
		const x = Math.round(workArea.x + (workArea.width - UPDATE_TOAST_WIDTH) / 2);
		const y = Math.round(
			workArea.y + workArea.height - UPDATE_TOAST_HEIGHT - HUD_EDGE_MARGIN_DIP,
		);

		return {
			x,
			y,
			width: UPDATE_TOAST_WIDTH,
			height: UPDATE_TOAST_HEIGHT,
		};
	}

	const primaryDisplay = getScreen().getPrimaryDisplay();
	const { workArea } = primaryDisplay;
	return {
		x: Math.round(workArea.x + (workArea.width - UPDATE_TOAST_WIDTH) / 2),
		y: Math.round(workArea.y + workArea.height - UPDATE_TOAST_HEIGHT - HUD_EDGE_MARGIN_DIP),
		width: UPDATE_TOAST_WIDTH,
		height: UPDATE_TOAST_HEIGHT,
	};
}

function positionUpdateToastWindow() {
	if (!updateToastWindow || updateToastWindow.isDestroyed()) {
		return;
	}

	updateToastWindow.setBounds(getUpdateToastBounds(), false);
	updateToastWindow.moveTop();
}

function setHudOverlayFallbackExpanded(expanded: boolean) {
	if (hudOverlayRecordingActive) {
		hudOverlayFallbackExpanded = false;
		return;
	}

	hudOverlayFallbackExpanded = expanded;
	if (
		!hudOverlayWindow ||
		hudOverlayWindow.isDestroyed() ||
		isHudOverlayMousePassthroughSupported()
	) {
		return;
	}

	const { workArea } = getHudOverlayDisplay();
	const nextBounds = resizeHudOverlayFallbackBounds(
		workArea,
		x11HudDraggedBounds ?? hudOverlayWindow.getBounds(),
		expanded,
	);
	hudOverlayWindow.setBounds(nextBounds, false);
	positionUpdateToastWindow();
	if (hudOverlayWindow.isVisible()) {
		hudOverlayWindow.moveTop();
	}
}

function setHudOverlayMousePassthrough(ignore: boolean) {
	// Retain the latest requested state while source selection temporarily forces passthrough.
	hudOverlayIgnoringMouse = ignore;
	const effectiveIgnore =
		hudOverlaySourceSelectionActive && !hudOverlayRecordingActive ? true : ignore;

	if (hudOverlayMouseReassertTimer) {
		clearTimeout(hudOverlayMouseReassertTimer);
		hudOverlayMouseReassertTimer = null;
	}

	if (!hudOverlayWindow || hudOverlayWindow.isDestroyed()) {
		return;
	}

	if (hudOverlayRecordingActive) {
		hudOverlayFallbackExpanded = false;
		applyHudOverlayBounds();
	}

	if (!isHudOverlayMousePassthroughSupported()) {
		if (process.platform !== "linux") {
			setHudOverlayFallbackExpanded(!effectiveIgnore);
		}
		hudOverlayWindow.setIgnoreMouseEvents(false);
		return;
	}

	if (effectiveIgnore) {
		hudOverlayWindow.setIgnoreMouseEvents(true, { forward: true });
		return;
	}

	hudOverlayWindow.setIgnoreMouseEvents(false);
}

ipcMain.on("hud-overlay-set-ignore-mouse", (_event, ignore: boolean) => {
	setHudOverlayMousePassthrough(Boolean(ignore));
});

function useX11HudWindowDrag() {
	return supportsX11HudWindowDrag(
		process.platform,
		process.env,
		app.commandLine.getSwitchValue("ozone-platform"),
	);
}

function isHudOverlayResizable() {
	return supportsResizableHudOverlay(
		process.platform,
		process.env,
		app.commandLine.getSwitchValue("ozone-platform"),
	);
}

function applyX11HudRecordingShape(win: BrowserWindow, regions?: HudOverlayRegion[]) {
	const shape =
		hudOverlayRecordingActive && Array.isArray(regions)
			? getX11HudRecordingShape(regions, win.getContentBounds())
			: [];
	const key = shape.length ? JSON.stringify(shape) : "";
	if (key === x11HudRecordingShapeKey) return;
	// X11 keeps an empty shape, which leaves a frozen HUD that ignores clicks.
	win.setShape(shape.length ? shape : [X11_HUD_FULL_SHAPE]);
	x11HudRecordingShapeKey = key;
}

ipcMain.on("hud-overlay-set-popover-open", (event, open: boolean) => {
	if (
		!useX11HudWindowDrag() ||
		hudOverlayRecordingActive ||
		hudOverlaySourceSelectionActive ||
		!hudOverlayWindow ||
		hudOverlayWindow.isDestroyed() ||
		event.sender !== hudOverlayWindow.webContents ||
		typeof open !== "boolean" ||
		open === hudOverlayFallbackExpanded
	) {
		return;
	}
	setHudOverlayFallbackExpanded(open);
});

ipcMain.on("hud-overlay-set-source-selection-active", (_event, active: boolean) => {
	hudOverlaySourceSelectionActive = Boolean(active);
	if (hudOverlaySourceSelectionActive) {
		hudOverlayFallbackExpanded = false;
		applyHudOverlayBounds();
		setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
		return;
	}

	setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
});

// Keep compatibility with existing drag IPC/state.
let hudUserPosition: { x: number; y: number } | null = null;
let hudDragOffset: { x: number; y: number } | null = null;
let hudDragLastCursor: { x: number; y: number } | null = null;
let hudDragStartBounds: HudOverlayWorkArea | null = null;

ipcMain.on("hud-overlay-drag", (event, phase: string, screenX: number, screenY: number) => {
	const win = getHudOverlayWindow();
	const x11 = useX11HudWindowDrag();
	if (!win || event.sender !== win.webContents || (process.platform === "linux" && !x11)) return;
	if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return;

	if (phase === "start") {
		const bounds = win.getBounds();
		hudDragOffset = { x: screenX - bounds.x, y: screenY - bounds.y };
		hudDragLastCursor = { x: screenX, y: screenY };
		hudDragStartBounds = bounds;
	} else if (phase === "move" && hudDragOffset && hudDragStartBounds) {
		if (
			hudDragLastCursor &&
			hudDragLastCursor.x === screenX &&
			hudDragLastCursor.y === screenY
		) {
			return;
		}

		hudDragLastCursor = { x: screenX, y: screenY };
		const targetX = Math.round(screenX - hudDragOffset.x);
		const targetY = Math.round(screenY - hudDragOffset.y);
		win.setBounds(
			{
				x: targetX,
				y: targetY,
				width: hudDragStartBounds.width,
				height: hudDragStartBounds.height,
			},
			false,
		);
	} else if (phase === "end" && hudDragStartBounds) {
		const finalBounds = win.getBounds();
		hudUserPosition = { x: finalBounds.x, y: finalBounds.y };
		if (
			x11 &&
			(finalBounds.x !== hudDragStartBounds.x || finalBounds.y !== hudDragStartBounds.y)
		) {
			x11HudDraggedBounds = finalBounds;
			applyHudOverlayBounds();
		}

		hudDragOffset = null;
		hudDragLastCursor = null;
		hudDragStartBounds = null;
	}
});

ipcMain.on("hud-overlay-hide", (event) => {
	const window = getHudOverlayWindow();
	if (!window || window.webContents !== event.sender || !window.isVisible()) return;
	hiddenHud = { window, restoreOnActivation: true };
	window.hide();
});

ipcMain.handle("get-hud-overlay-capture-protection", () => {
	const enabled = loadHudOverlayCaptureProtectionSetting();

	return {
		success: true,
		enabled,
	};
});

ipcMain.handle("get-hud-overlay-mouse-passthrough-supported", () => {
	return {
		success: true,
		supported: isHudOverlayMousePassthroughSupported(),
		dragX11Window: useX11HudWindowDrag(),
	};
});

ipcMain.on("hud-overlay-set-webcam-preview-visible", (_event, visible: boolean) => {
	const nextVisible = Boolean(visible);
	if (hudOverlayWebcamPreviewVisible === nextVisible) {
		return;
	}

	hudOverlayWebcamPreviewVisible = nextVisible;
	if (hudOverlayRecordingActive) {
		applyHudOverlayBounds();
	}
});

ipcMain.on(
	"hud-overlay-set-interactive-bounds",
	(
		event,
		bounds:
			| Array<{ left: number; top: number; right: number; bottom: number; shape?: "ellipse" }>
			| null
			| undefined,
		recordingShape?: HudOverlayRegion[],
	) => {
		const win = getHudOverlayWindow();
		const x11 = useX11HudWindowDrag();
		if (x11 && win?.webContents === event.sender) {
			applyX11HudRecordingShape(win, recordingShape);
		}
		if (
			!Array.isArray(bounds) ||
			bounds.some(
				(rect) =>
					!rect ||
					typeof rect !== "object" ||
					![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite) ||
					rect.right < rect.left ||
					rect.bottom < rect.top,
			)
		) {
			hudOverlayInteractiveBounds = null;
			return;
		}

		hudOverlayInteractiveBounds = bounds;
	},
);

export function getHudOverlayInteractiveBounds() {
	return hudOverlayInteractiveBounds;
}

// Keep a token until Windows confirms release. A disabled HUD at initial mount
// needs no probe, but a failed release must still be retried.
let windowsTeleprompterRequest: symbol | undefined;
ipcMain.handle("hud-overlay-set-teleprompter-active", async (event, active: boolean) => {
	const hud = getHudOverlayWindow();
	if (!hud || hud.webContents !== event.sender || typeof active !== "boolean") return false;
	// The requested state can already be false while a native release is pending or failed.
	const needsNativeUpdate = process.platform === "darwin" && Boolean(nativeCaptureProcess);
	if (
		!active &&
		!hudOverlayTeleprompterActive &&
		!needsNativeUpdate &&
		!windowsTeleprompterRequest
	)
		return true;
	hudOverlayTeleprompterActive = active;
	const applied = reassertHudOverlayCaptureProtection();
	if (process.platform === "win32") {
		const request = Symbol();
		windowsTeleprompterRequest = request;
		const expected = shouldProtectHudWindow(getHudOverlayCaptureProtectionEnabled());
		const confirmed = applied && (await confirmWindowsDisplayAffinity(hud, expected));
		if (
			windowsTeleprompterRequest !== request ||
			getHudOverlayWindow() !== hud ||
			hud.webContents !== event.sender
		)
			return false;
		if (
			!confirmed ||
			expected !== shouldProtectHudWindow(getHudOverlayCaptureProtectionEnabled())
		) {
			hudOverlayTeleprompterActive = false;
			if (active) reassertHudOverlayCaptureProtection();
			return false;
		}
		if (!active) windowsTeleprompterRequest = undefined;
		return true;
	}
	// ScreenCaptureKit can already be running before the renderer enters recording.
	// Never let the HUD reveal the script on an unconfirmed live filter update.
	if (needsNativeUpdate) {
		const result = await queueHudCaptureProtection();
		if (!result.success) return false;
	}
	return (
		getHudOverlayWindow()?.webContents === event.sender &&
		hudOverlayTeleprompterActive === active
	);
});

// The macOS HUD uses a non-activating panel for script editing.
ipcMain.on("hud-overlay-set-keyboard-focus", (event, focus: boolean) => {
	const hud = getHudOverlayWindow();
	if (!hud || hud.webContents !== event.sender || process.platform !== "darwin") return;
	setTeleprompterFocus(hud, focus);
});

let hudCaptureProtectionUpdates = Promise.resolve();
ipcMain.handle("set-hud-overlay-capture-protection", (_event, enabled: boolean) =>
	queueHudCaptureProtection(Boolean(enabled)),
);
function queueHudCaptureProtection(enabled?: boolean) {
	// Settings can be open in more than one window. Match each helper acknowledgement
	// to one change and persist preferences in the same order as capture updates.
	const update = hudCaptureProtectionUpdates.then(() => setHudCaptureProtection(enabled));
	hudCaptureProtectionUpdates = update.then(
		() => undefined,
		() => undefined,
	);
	return update;
}

async function setHudCaptureProtection(enabled?: boolean) {
	const preference = enabled ?? loadHudOverlayCaptureProtectionSetting();
	// ScreenCaptureKit ignores window content protection. Update its live filter
	// before saving the preference or reporting that the change succeeded.
	if (process.platform === "darwin" && nativeCaptureProcess) {
		try {
			const excludedProcessIds = getHudCaptureExcludedProcessIds(
				"darwin",
				preference || hudOverlayTeleprompterActive,
				process.pid,
			);
			await sendNativeHudCaptureExclusions(nativeCaptureProcess, excludedProcessIds);
		} catch (error) {
			console.warn("Failed to update HUD capture filter:", error);
			return { success: false, enabled: hudOverlayHiddenFromCapture };
		}
	}
	if (enabled !== undefined) {
		hudOverlayHiddenFromCapture = enabled;
		persistHudOverlayCaptureProtectionSetting(enabled);
	}

	reassertHudOverlayCaptureProtection();

	return {
		success: true,
		enabled: hudOverlayHiddenFromCapture,
	};
}

const editorWindows = new Set<BrowserWindow>();
let recordingPreparationActive = false;
let readyRecordingHud: BrowserWindow | null = null;
const recordingHudHandoff = createRecordingHudHandoff();
// Project work supersedes a pending hide, not the recording or webcam preview.
export function cancelPendingEditorHide(sender: Electron.WebContents) {
	recordingHudHandoff.cancelFor(BrowserWindow.fromWebContents(sender));
}
function getHudEditorMode() {
	return isHudInEditorMode(
		editorWindows.size,
		recordingPreparationActive,
		hudOverlayRecordingActive,
	);
}
export function setHudRecordingPreparationActive(active: boolean, editorToHide?: BrowserWindow) {
	recordingPreparationActive = active;
	recordingHudHandoff.waitForHud(active ? (editorToHide ?? null) : null);
	notifyEditorMode();
	recordingHudHandoff.complete(readyRecordingHud);
}
function notifyEditorMode() {
	if (hudOverlayWindow && !hudOverlayWindow.webContents.isDestroyed()) {
		hudOverlayWindow.webContents.send("editor-mode-changed", getHudEditorMode());
	}
}
ipcMain.handle("get-editor-mode", getHudEditorMode);

export function createHudOverlayWindow(): BrowserWindow {
	const perfStart = Date.now();
	loadHudOverlayCaptureProtectionSetting();
	hudOverlayFallbackExpanded = false;
	hudOverlayWebcamPreviewVisible = false;
	x11HudDraggedBounds = undefined;
	hudDragOffset = null;
	hudDragLastCursor = null;
	hudDragStartBounds = null;
	const initialBounds = getHudOverlayBounds();
	const resizableHud = isHudOverlayResizable();
	let hasShownHudWindow = false;

	const win = new BrowserWindow({
		width: initialBounds.width,
		height: initialBounds.height,
		x: initialBounds.x,
		y: initialBounds.y,
		frame: false,
		transparent: true,
		backgroundColor: "#00000000",
		// Allow user/compositor resizing on non-X11 Linux (Wayland), where mouse
		// passthrough and client-side window positioning are unavailable.
		resizable: resizableHud,
		...(resizableHud ? { minWidth: 460, minHeight: 110 } : {}),
		alwaysOnTop: true,
		// The HUD is Recordly's persistent top-level window, so it owns the
		// Windows taskbar entry while auxiliary overlays stay hidden there.
		...getHudOverlayTaskbarOptions(process.platform),
		hasShadow: false,
		show: false,
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
			webSecurity: true,
			backgroundThrottling: false,
		},
	});
	// Keep the recording controls and webcam above normal and full-screen apps.
	registerDesktopPresenceWindow(win, process.platform === "win32", true);
	// Transparent regions remain click-through via setIgnoreMouseEvents().
	win.setAlwaysOnTop(true, "screen-saver");
	if (process.platform === "darwin") {
		win.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
			skipTransformProcessType: true,
		});
	}

	/** The page stays blank until this arrives, then animates in from the Dock icon. */
	const announceShown = async () => {
		const dockIcon = await getDockIconInWindow(win);
		if (!win.isDestroyed()) win.webContents.send("hud-overlay-shown", dockIcon);
	};

	const showHudWindow = () => {
		if (hasShownHudWindow || win.isDestroyed() || hiddenHud?.window === win) {
			return;
		}
		if (
			updateToastWindow &&
			!updateToastWindow.isDestroyed() &&
			updateToastWindow.isVisible()
		) {
			hudWasVisibleBeforeUpdateToast = true;
			return;
		}
		hasShownHudWindow = true;
		// Showing or changing native window state can recreate platform window
		// flags. Reassert capture protection on both sides of the transition.
		applyHudOverlayCaptureProtectionToWindow(win, getHudOverlayCaptureProtectionEnabled());
		if (process.platform === "win32") {
			// A focusable window is required for a Windows taskbar entry, but the
			// always-on-top HUD must not steal focus when Recordly starts.
			win.showInactive();
		} else {
			win.show();
		}
		win.moveTop();
		applyHudOverlayCaptureProtectionToWindow(win, getHudOverlayCaptureProtectionEnabled());
		if (process.platform === "win32" && isHudOverlayMousePassthroughSupported()) {
			win.setIgnoreMouseEvents(false);
			setTimeout(() => {
				if (!win.isDestroyed()) {
					setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
				}
			}, 50);
		}
	};

	applyHudOverlayCaptureProtectionToWindow(win, getHudOverlayCaptureProtectionEnabled());
	win.on("show", () => {
		if (!win.isDestroyed()) {
			applyHudOverlayCaptureProtectionToWindow(win, getHudOverlayCaptureProtectionEnabled());
			if (hiddenHud?.window === win) hiddenHud = null;
			if (readyRecordingHud === win) recordingHudHandoff.complete(win);
			void announceShown();
			if (process.platform === "win32" && recordingFocusWindows.length > 0)
				raiseHudAboveRecordingFocus();
		}
	});
	win.on("restore", () => {
		if (!win.isDestroyed()) {
			if (process.platform === "win32" && recordingFocusWindows.length > 0)
				raiseHudAboveRecordingFocus();
		}
	});

	if (isHudOverlayMousePassthroughSupported()) {
		if (hudOverlayRecordingActive) {
			hudOverlayIgnoringMouse = false;
			win.setIgnoreMouseEvents(false);
		} else {
			hudOverlayIgnoringMouse = true;
			win.setIgnoreMouseEvents(true, { forward: true });
		}
	}

	// On Windows 11+, focus changes (e.g. showing a native notification) can break
	// setIgnoreMouseEvents forwarding on a transparent always-on-top window, making
	// it permanently click-through without hover detection.  Re-initialise the
	// pass-through-with-forwarding state whenever the window gains focus by toggling
	// the flag off then back on so the native WS_EX_TRANSPARENT flag is fully reset.
	if (process.platform === "win32" && isHudOverlayMousePassthroughSupported()) {
		win.on("focus", () => {
			if (!win.isDestroyed()) {
				win.setIgnoreMouseEvents(false);
				setTimeout(() => {
					if (!win.isDestroyed()) {
						setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
					}
				}, 50);
			}
		});
	}

	win.webContents.on("did-finish-load", () => {
		console.log(`[PERF:MAIN] HUD Window: did-finish-load in ${Date.now() - perfStart}ms`);
		win?.webContents.send("main-process-message", new Date().toLocaleString());
		// Safety fallback if renderer-ready signal never arrives.
		setTimeout(() => {
			showHudWindow();
		}, 1800);
	});

	// Safety net: on Linux the renderer may fail to fire did-finish-load
	// (for example due to GPU/VAAPI startup issues). Show the window after
	// ready-to-show as a fallback so the HUD still appears.
	win.once("ready-to-show", () => {
		setTimeout(() => {
			if (!win.isDestroyed() && !win.isVisible()) {
				showHudWindow();
			}
		}, 500);
	});

	win.webContents.on("did-start-loading", () => {
		if (readyRecordingHud === win) readyRecordingHud = null;
	});
	win.webContents.on("render-process-gone", () => {
		if (readyRecordingHud === win) readyRecordingHud = null;
		if (hudOverlayWindow === win) recordingHudHandoff.waitForHud(null);
	});
	const handleHudRendererReady = (event: IpcMainEvent) => {
		if (
			win.isDestroyed() ||
			hudOverlayWindow !== win ||
			event.sender !== win.webContents ||
			event.senderFrame !== win.webContents.mainFrame
		)
			return;
		readyRecordingHud = win;
		console.log(`[PERF:MAIN] HUD Window: renderer-ready in ${Date.now() - perfStart}ms`);
		if (win.isVisible()) void announceShown();
		showHudWindow();
		recordingHudHandoff.complete(win);
	};
	ipcMain.on("hud-overlay-renderer-ready", handleHudRendererReady);

	hudOverlayWindow = win;

	// Keep the last HUD position in sync with Linux window moves.
	if (process.platform === "linux") {
		win.on("moved", () => {
			if (win.isDestroyed()) return;
			const { x, y } = win.getBounds();
			hudUserPosition = { x, y };
		});
	}

	// Reset the user's saved HUD position when displays change so the bar
	// doesn't end up stranded off-screen after a monitor is disconnected.
	const screen = getScreen();
	const stopPointerRecovery =
		process.platform === "win32"
			? startHudPointerRecovery({
					canRecover: () =>
						!win.isDestroyed() && win.isVisible() && !hudOverlaySourceSelectionActive,
					getCursor: () => screen.getCursorScreenPoint(),
					getBounds: () => hudOverlayInteractiveBounds,
					recover: () => {
						// A sibling overlay or focus change can break forwarded mousemove.
						// Reassert the native flag over controls even if our cached state says
						// they are already interactive. The renderer still handles leaving,
						// popover dismissal and drag capture as usual.
						hudOverlayIgnoringMouse = false;
						win.setIgnoreMouseEvents(false);
					},
				})
			: () => undefined;
	const handleDisplayRemoved = () => {
		hudUserPosition = null;
		x11HudDraggedBounds = undefined;
		applyHudOverlayBounds();
	};
	const handleDisplayMetricsChanged = () => {
		if (
			hudUserPosition &&
			!isHudPositionOnDisplays(
				hudUserPosition,
				screen.getAllDisplays().map((display) => display.workArea),
			)
		) {
			hudUserPosition = null;
		}
		applyHudOverlayBounds();
	};
	screen.on("display-added", handleDisplayMetricsChanged);
	screen.on("display-removed", handleDisplayRemoved);
	screen.on("display-metrics-changed", handleDisplayMetricsChanged);

	win.on("closed", () => {
		stopPointerRecovery();
		ipcMain.removeListener("hud-overlay-renderer-ready", handleHudRendererReady);
		if (readyRecordingHud === win) readyRecordingHud = null;
		screen.removeListener("display-added", handleDisplayMetricsChanged);
		screen.removeListener("display-removed", handleDisplayRemoved);
		screen.removeListener("display-metrics-changed", handleDisplayMetricsChanged);
		if (hudOverlayWindow === win) {
			hudOverlayWindow = null;
			windowsTeleprompterRequest = undefined;
			hudOverlayTeleprompterActive = false;
			recordingHudHandoff.waitForHud(null);
			x11HudRecordingShapeKey = "";
			hiddenHud = null;
			hudOverlayInteractiveBounds = null;
			recordingPreparationActive = false;
			hudCaptureStarting = false;
			hudOverlayRecordingActive = false;
		}
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=hud-overlay");
	} else {
		loadPackagedRendererWindow(win, { windowType: "hud-overlay" });
	}

	return win;
}

export function getHudOverlayWindow(): BrowserWindow | null {
	return hudOverlayWindow && !hudOverlayWindow.isDestroyed() ? hudOverlayWindow : null;
}

export function isHudHiddenByUser(): boolean {
	const hud = getHudOverlayWindow();
	return Boolean(hud && hiddenHud?.window === hud && !hud.isVisible());
}

export function shouldRestoreHiddenHudOnActivation(): boolean {
	return hiddenHud?.restoreOnActivation === true && isHudHiddenByUser();
}

export function cancelHiddenHudRestoreOnActivation(): void {
	if (hiddenHud) {
		hiddenHud.restoreOnActivation = false;
	}
}

/**
 * Re-initialise the HUD overlay's mouse passthrough state.
 *
 * On Windows 11+, any new BrowserWindow appearing (even focusable:false ones
 * like the source highlight overlay) can silently corrupt the
 * WS_EX_TRANSPARENT flag that backs setIgnoreMouseEvents forwarding.  Call
 * this after any operation that creates or destroys a sibling window so that
 * hover detection on the HUD is immediately restored without requiring the
 * user to move their mouse over the bar.
 */
export function reassertHudOverlayMousePassthrough(): void {
	if (process.platform !== "win32" || !isHudOverlayMousePassthroughSupported()) {
		return;
	}

	const hud = getHudOverlayWindow();
	if (!hud) {
		return;
	}

	// Toggle off then back on so the native WS_EX_TRANSPARENT flag is fully
	// re-initialised rather than merely re-asserted in a potentially broken state.
	hud.setIgnoreMouseEvents(false);
	if (hudOverlayMouseReassertTimer) {
		clearTimeout(hudOverlayMouseReassertTimer);
	}
	hudOverlayMouseReassertTimer = setTimeout(() => {
		hudOverlayMouseReassertTimer = null;
		if (!hud.isDestroyed()) {
			setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
		}
	}, 50);
}

export function setHudOverlayRecordingActive(recording: boolean): void {
	hudCaptureStarting = false;
	hudOverlayRecordingActive = Boolean(recording);
	if (!recording && x11HudRecordingShapeKey) {
		const win = getHudOverlayWindow();
		if (win) applyX11HudRecordingShape(win);
	}
	notifyEditorMode();
	hudOverlayFallbackExpanded = false;
	applyHudOverlayBounds();
	reassertHudOverlayCaptureProtection();
	// Keep whatever hover state the renderer last reported. Forcing passthrough
	// here made the HUD click-through right after the user pressed record, so the
	// stop button swallowed clicks until the pointer moved again.
	setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
}

export function createUpdateToastWindow(): BrowserWindow {
	const initialBounds = getUpdateToastBounds();

	const win = new BrowserWindow({
		width: initialBounds.width,
		height: initialBounds.height,
		x: initialBounds.x,
		y: initialBounds.y,
		frame: false,
		transparent: true,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		hasShadow: false,
		show: false,
		focusable: true,
		backgroundColor: "#00000000",
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
			backgroundThrottling: false,
		},
	});

	if (process.platform === "darwin") {
		win.setAlwaysOnTop(true, "status");
	}

	win.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		// Keep Recordly a foreground application so macOS does not temporarily
		// remove its Dock icon while showing an overlay window.
		skipTransformProcessType: process.platform === "darwin",
	});
	updateToastWindow = win;

	win.on("closed", () => {
		if (updateToastWindow === win) {
			updateToastWindow = null;
		}
		restoreHudAfterUpdateToast();
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=update-toast");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "update-toast" },
		});
	}

	return win;
}

export function getUpdateToastWindow(): BrowserWindow | null {
	return updateToastWindow && !updateToastWindow.isDestroyed() ? updateToastWindow : null;
}

export function showUpdateToastWindow(): BrowserWindow {
	const win = getUpdateToastWindow() ?? createUpdateToastWindow();
	const hud = getHudOverlayWindow();
	if (!win.isVisible()) {
		hudWasVisibleBeforeUpdateToast = Boolean(hud?.isVisible());
	}
	if (hud?.isVisible()) {
		hud.hide();
	}
	positionUpdateToastWindow();
	if (!win.isVisible()) {
		if (process.platform === "win32") {
			win.show();
		} else {
			win.showInactive();
		}
	}
	win.moveTop();

	return win;
}

function restoreHudAfterUpdateToast(): void {
	if (!hudWasVisibleBeforeUpdateToast) {
		return;
	}

	hudWasVisibleBeforeUpdateToast = false;
	const hud = getHudOverlayWindow();
	if (!hud) {
		return;
	}

	if (process.platform === "win32") {
		hud.showInactive();
	} else {
		hud.show();
	}
	hud.moveTop();
	setHudOverlayMousePassthrough(hudOverlayIgnoringMouse);
}

export function hideUpdateToastWindow(): void {
	if (updateToastWindow && !updateToastWindow.isDestroyed()) {
		updateToastWindow.hide();
	}
	restoreHudAfterUpdateToast();
}

function loadPackagedRendererWindow(
	win: BrowserWindow,
	query: Record<string, string>,
	onFileLoadFailure?: () => void,
) {
	const queryString = new URLSearchParams(query).toString();
	const indexHtmlPath = path.join(RENDERER_DIST, "index.html");
	const packagedRendererBaseUrl = getPackagedRendererBaseUrl();
	const webContents = win.webContents;

	const loadFromFile = () => {
		if (win.isDestroyed()) {
			return;
		}

		console.log("[editor-window] load-file", indexHtmlPath);
		void win.loadFile(indexHtmlPath, { query }).catch((error) => {
			if (win.isDestroyed()) return;
			console.error("[editor-window] bundled renderer failed to load", error);
			onFileLoadFailure?.();
		});
	};

	if (!packagedRendererBaseUrl) {
		loadFromFile();
		return;
	}

	const targetUrl = `${packagedRendererBaseUrl}/?${queryString}`;
	let settled = false;
	let timeoutId: NodeJS.Timeout | null = setTimeout(() => {
		fallbackToFile("load-timeout");
	}, 5000);

	const clearTimeoutIfNeeded = () => {
		if (timeoutId) {
			clearTimeout(timeoutId);
			timeoutId = null;
		}
	};

	const detachLoadListeners = () => {
		clearTimeoutIfNeeded();
		if (webContents.isDestroyed()) {
			return;
		}

		webContents.removeListener("did-navigate", handleDidNavigate);
		webContents.removeListener("did-fail-load", handleDidFailLoad);
		webContents.removeListener("did-finish-load", handleDidFinishLoad);
	};

	const fallbackToFile = (reason: string, details?: Record<string, unknown>) => {
		if (settled || win.isDestroyed()) {
			return;
		}

		settled = true;
		detachLoadListeners();
		console.warn("[editor-window] packaged renderer URL failed, falling back to file", {
			reason,
			targetUrl,
			...details,
		});
		loadFromFile();
	};

	const handleDidNavigate = (_event: Electron.Event, url: string, httpResponseCode: number) => {
		if (url === targetUrl && httpResponseCode >= 200 && httpResponseCode < 300) {
			// Slow scripts can delay did-finish-load after the local server has responded.
			// Keep the loopback document so features such as the export worker retain its origin.
			clearTimeoutIfNeeded();
		}
	};

	const handleDidFailLoad = (
		_event: Electron.Event,
		errorCode: number,
		errorDescription: string,
		validatedURL: string,
		isMainFrame: boolean,
	) => {
		if (!isMainFrame || validatedURL !== targetUrl) {
			return;
		}

		fallbackToFile("did-fail-load", {
			errorCode,
			errorDescription,
			validatedURL,
		});
	};

	const handleDidFinishLoad = () => {
		if (webContents.getURL() !== targetUrl) {
			return;
		}

		settled = true;
		detachLoadListeners();
	};

	webContents.on("did-navigate", handleDidNavigate);
	webContents.on("did-fail-load", handleDidFailLoad);
	webContents.on("did-finish-load", handleDidFinishLoad);
	win.once("closed", clearTimeoutIfNeeded);

	console.log("[editor-window] load-url", targetUrl);
	void win.loadURL(targetUrl).catch((error) => {
		fallbackToFile("load-url-rejected", {
			error: error instanceof Error ? error.message : String(error),
		});
	});
}

export function createEditorWindow(inactive = false, background = false): BrowserWindow {
	const perfStart = Date.now();
	console.log("[PERF:MAIN] createEditorWindow: STARTED");
	const isMac = process.platform === "darwin";
	const { workArea } = getScreen().getPrimaryDisplay();

	// Centre the 14-point native buttons in AppFrameHeader's 56-point bar.
	const trafficLightPosition = { x: 16, y: 21 };
	const win = new BrowserWindow({
		...workArea,
		minWidth: Math.min(800, workArea.width),
		minHeight: Math.min(600, workArea.height),
		...(!isMac && { frame: false }),
		...(process.platform !== "darwin" && {
			icon: WINDOW_ICON_PATH,
		}),
		...(isMac && {
			titleBarStyle: "hiddenInset",
			trafficLightPosition,
		}),
		autoHideMenuBar: !isMac,
		transparent: false,
		resizable: true,
		alwaysOnTop: false,
		skipTaskbar: false,
		title: "Recordly",
		show: false,
		backgroundColor: "#000000",
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
			webSecurity: true,
			backgroundThrottling: false,
		},
	});

	recordingPreparationActive = false;
	registerDesktopPresenceWindow(win);
	editorWindows.add(win);
	notifyEditorMode();
	const opening = startMainDiagnosticOperation(
		"editor.window-open",
		"editor",
		win.webContents.id,
	);
	win.once("closed", () => {
		opening.finish("cancelled");
		editorWindows.delete(win);
		notifyEditorMode();
	});

	const publishWindowChrome = () => {
		if (!win.isDestroyed())
			win.webContents.send("window-chrome-changed", {
				trafficLightsVisible: isMac && !win.isFullScreen() && !win.isSimpleFullScreen(),
				customControls: !isMac,
				maximized: win.isMaximized(),
			});
	};
	win.on("enter-full-screen", publishWindowChrome);
	win.on("leave-full-screen", publishWindowChrome);
	win.on("resize", publishWindowChrome);
	win.on("maximize", publishWindowChrome);
	win.on("unmaximize", publishWindowChrome);
	win.webContents.on("did-finish-load", publishWindowChrome);
	if (isMac) {
		// AppKit can reset the inset while showing or repositioning a hidden MCP editor.
		const alignWindowButtons = () => {
			if (!win.isDestroyed() && !win.isFullScreen() && !win.isSimpleFullScreen())
				win.setWindowButtonPosition(trafficLightPosition);
		};
		win.on("show", () => setImmediate(alignWindowButtons));
		win.on("moved", alignWindowButtons);
		win.on("leave-full-screen", alignWindowButtons);
	}

	win.once("ready-to-show", () => {
		console.log(`[PERF:MAIN] Editor Window: ready-to-show in ${Date.now() - perfStart}ms`);
		if (background) return;
		if (inactive) win.showInactive();
		else win.show();
	});

	win.webContents.on("did-finish-load", () => {
		opening.finish("succeeded");
		console.log(`[PERF:MAIN] Editor Window: did-finish-load in ${Date.now() - perfStart}ms`);
		void recordAppProcessDiagnostic(
			"info",
			`editor document loaded elapsedMs=${Date.now() - perfStart}`,
		);
		win?.webContents.send("main-process-message", new Date().toLocaleString());
		// Fallback for Linux/Wayland where `ready-to-show` may not fire reliably.
		if (!background && !win.isDestroyed() && !win.isVisible()) {
			console.log("[editor-window] forcing show after did-finish-load");
			if (inactive) win.showInactive();
			else win.show();
		}
	});

	win.webContents.on(
		"did-fail-load",
		(_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
			console.error("[editor-window] did-fail-load", {
				errorCode,
				errorDescription,
				validatedURL,
			});
			// Chromium uses ERR_ABORTED for deliberately cancelled navigations.
			if (isMainFrame && errorCode !== -3) {
				if (VITE_DEV_SERVER_URL) opening.finish("failed");
				void recordAppProcessDiagnostic(
					"error",
					`editor document failed to load code=${errorCode}`,
				);
			}
		},
	);

	win.webContents.on("render-process-gone", (_event, details) => {
		console.error("[editor-window] render-process-gone", details);
		if (details.reason !== "clean-exit") {
			opening.finish("failed");
			void recordAppProcessDiagnostic(
				"error",
				`editor renderer exited reason=${details.reason} exitCode=${details.exitCode}`,
			);
		}
	});
	win.on("unresponsive", () => {
		void recordAppProcessDiagnostic("warn", "editor renderer unresponsive");
	});
	win.on("responsive", () => {
		void recordAppProcessDiagnostic("info", "editor renderer responsive again");
	});

	win.on("show", () => {
		console.log("[editor-window] show");
	});

	win.on("focus", () => {
		console.log("[editor-window] focus");
	});

	win.on("enter-full-screen", () => {
		if (!win.isDestroyed()) win.webContents.send("window-fullscreen-changed", true);
	});

	win.on("leave-full-screen", () => {
		if (!win.isDestroyed()) win.webContents.send("window-fullscreen-changed", false);
	});

	opening.step("load-document");
	if (VITE_DEV_SERVER_URL) {
		const query = new URLSearchParams(getEditorWindowQuery());
		win.loadURL(`${VITE_DEV_SERVER_URL}?${query.toString()}`);
	} else {
		loadPackagedRendererWindow(win, getEditorWindowQuery(), () => opening.finish("failed"));
	}

	return win;
}

function getOnboardingWindowBounds() {
	const { x, y, width, height } = getScreen().getPrimaryDisplay().workArea;
	const side = Math.min(width, Math.round(height * 0.85));
	return {
		x: Math.round(x + (width - side) / 2),
		y: Math.round(y + (height - side) / 2),
		width: side,
		height: side,
	};
}

function bringOnboardingWindowForward(win: BrowserWindow): void {
	win.show();
	if (process.platform === "darwin") app.focus({ steal: true });
	win.moveTop();
	win.focus();
}

export function focusOnboardingWindow(): void {
	const win = getOnboardingWindow();
	if (!win) return;
	if (startupOnboarding?.window === win && startupOnboarding.waiting) return;
	if (win.isMinimized()) win.restore();
	if (onboardingIntroWindow && !onboardingIntroWindow.isDestroyed() && !win.isVisible()) return;
	bringOnboardingWindowForward(win);
}

export function getStartupOnboardingWindow(): BrowserWindow | null {
	return startupOnboarding?.window ?? null;
}

export function revealStartupOnboardingWindow(): void {
	if (startupOnboarding?.waiting) {
		startupOnboarding.waiting = false;
		focusOnboardingWindow();
	}
}

export function getOnboardingWindow(): BrowserWindow | null {
	return onboardingWindow && !onboardingWindow.isDestroyed() ? onboardingWindow : null;
}

function shouldHideDuringOnboarding(win: BrowserWindow, other: BrowserWindow): boolean {
	return (
		other !== win &&
		other !== onboardingIntroWindow &&
		!other.isDestroyed() &&
		permissionAccessoryWindowOwners.get(other) !== win
	);
}

function hideOtherOnboardingWindows(win: BrowserWindow) {
	for (const other of BrowserWindow.getAllWindows()) {
		if (shouldHideDuringOnboarding(win, other)) other.hide();
	}
}

/** Keep existing windows, delayed loads and tray restores behind onboarding. */
function enforceOnboardingWindowExclusivity(win: BrowserWindow): () => void {
	const listeners = new Map<BrowserWindow, () => void>();
	const deferredWindows = new Set<BrowserWindow>();
	const watch = (other: BrowserWindow) => {
		if (other === win || other.isDestroyed() || listeners.has(other)) return;
		const hide = () => {
			if (!win.isDestroyed() && shouldHideDuringOnboarding(win, other)) {
				if (other.isVisible()) deferredWindows.add(other);
				other.hide();
			}
		};
		listeners.set(other, hide);
		other.on("show", hide);
		other.on("restore", hide);
		hide();
	};
	const onCreated = (_event: Electron.Event, other: BrowserWindow) => watch(other);
	app.on("browser-window-created", onCreated);
	for (const other of BrowserWindow.getAllWindows()) watch(other);
	const release = () => {
		win.removeListener("closed", release);
		app.removeListener("browser-window-created", onCreated);
		for (const [other, hide] of listeners) {
			other.removeListener("show", hide);
			other.removeListener("restore", hide);
		}
		// Permissions completion prepares the HUD before dismissing onboarding.
		// Restore it along with any existing windows once onboarding is hidden.
		for (const other of deferredWindows) {
			if (!other.isDestroyed()) other.show();
		}
	};
	win.once("closed", release);
	return release;
}

export function replayOnboardingIntro(owner: BrowserWindow): boolean {
	if (
		app.isPackaged ||
		!VITE_DEV_SERVER_URL ||
		(process.platform !== "darwin" && process.platform !== "win32") ||
		getOnboardingWindow()
	) {
		return false;
	}
	if (onboardingIntroReplayWindow && !onboardingIntroReplayWindow.isDestroyed()) return true;

	const bounds = getScreen().getDisplayMatching(owner.getBounds()).bounds;
	const replay = startOnboardingIntro(
		bounds,
		path.join(electronWindowsDir, "preload.js"),
		(backdrop) => {
			void backdrop
				.loadURL(`${VITE_DEV_SERVER_URL}?windowType=onboarding-intro`)
				.catch(() => {
					if (!backdrop.isDestroyed()) backdrop.destroy();
				});
		},
	);
	onboardingIntroReplayWindow = replay;
	const closeReplay = () => {
		if (!replay.isDestroyed()) replay.destroy();
	};
	owner.once("closed", closeReplay);
	replay.once("closed", () => {
		owner.removeListener("closed", closeReplay);
		if (onboardingIntroReplayWindow === replay) onboardingIntroReplayWindow = null;
	});
	return true;
}

export function showOnboardingWindow(options?: {
	preview?: boolean;
	intro?: boolean;
	startup?: boolean;
	permissionsOnly?: boolean;
}): BrowserWindow {
	const permissionsOnly = options?.permissionsOnly === true;
	const query = {
		windowType: "onboarding",
		...(options?.startup ? { startup: "1" } : {}),
		...(permissionsOnly ? { permissionsOnly: "1" } : {}),
		...(!app.isPackaged && typeof options?.preview === "boolean"
			? { onboardingPreview: options.preview ? "1" : "0" }
			: {}),
	};
	const load = (win: BrowserWindow, query: Record<string, string>) => {
		if (process.platform === "darwin" && query.windowType === "onboarding") {
			// Start alongside the welcome renderer. Later navigation releases the warm panel.
			const preloadPanels = (
				event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
			) => {
				if (!event.isMainFrame || event.isSameDocument) return;
				win.webContents.removeListener("did-start-navigation", preloadPanels);
				preloadMissingPermissionAccessories(win.webContents);
			};
			win.webContents.on("did-start-navigation", preloadPanels);
		}
		if (VITE_DEV_SERVER_URL) {
			void win
				.loadURL(`${VITE_DEV_SERVER_URL}?${new URLSearchParams(query)}`)
				.catch((error) => console.error("[onboarding] Could not load window", error));
		} else {
			loadPackagedRendererWindow(win, query);
		}
	};
	if (onboardingWindow && !onboardingWindow.isDestroyed()) {
		hideOtherOnboardingWindows(onboardingWindow);
		if (!app.isPackaged && typeof options?.preview === "boolean") {
			const intro = onboardingIntroWindow && !onboardingIntroWindow.isDestroyed();
			load(onboardingWindow, intro ? { ...query, welcomeSoundtrack: "intro" } : query);
		}
		onboardingWindow.setBounds(getOnboardingWindowBounds());
		focusOnboardingWindow();
		return onboardingWindow;
	}

	const bounds = getOnboardingWindowBounds();
	const minimumSide = Math.min(360, bounds.width);
	const win = new BrowserWindow({
		...bounds,
		minWidth: minimumSide,
		minHeight: minimumSide,
		...(process.platform !== "darwin" && { icon: WINDOW_ICON_PATH }),
		frame: false,
		alwaysOnTop: false,
		autoHideMenuBar: true,
		resizable: true,
		show: false,
		backgroundColor: "#111214",
		title: nativeT("welcome"),
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
			webSecurity: true,
			backgroundThrottling: false,
		},
	});
	registerDesktopPresenceWindow(win);
	if (process.platform !== "darwin") win.setMenu(null);
	onboardingWindow = win;
	if (options?.startup) startupOnboarding = { window: win, waiting: true };
	releaseOnboardingExclusivity = enforceOnboardingWindowExclusivity(win);
	win.once("closed", () => {
		if (onboardingWindow === win) {
			onboardingWindow = null;
			releaseOnboardingExclusivity = undefined;
		}
		if (startupOnboarding?.window === win) startupOnboarding = undefined;
	});
	hideOtherOnboardingWindows(win);
	const show = () => {
		if (startupOnboarding?.window === win) startupOnboarding.waiting = false;
		win.setBounds(bounds);
		bringOnboardingWindowForward(win);
	};
	const playIntro =
		(process.platform === "darwin" || process.platform === "win32") &&
		(options?.intro || (!permissionsOnly && !app.isPackaged && options?.preview));
	const playIntroWithoutPopup = options?.startup && permissionsOnly;
	if (playIntro) {
		const intro = startOnboardingIntro(
			getScreen().getPrimaryDisplay().bounds,
			path.join(electronWindowsDir, "preload.js"),
			(backdrop) => load(backdrop, { windowType: "onboarding-intro" }),
			playIntroWithoutPopup ? undefined : { popup: win, show },
		);
		onboardingIntroWindow = intro;
		intro.once("closed", () => {
			if (onboardingIntroWindow === intro) onboardingIntroWindow = null;
			if (playIntroWithoutPopup && !win.isDestroyed()) load(win, query);
		});
		if (playIntroWithoutPopup) {
			win.once("closed", () => {
				if (!intro.isDestroyed()) intro.destroy();
			});
			return win;
		}
	} else if (!options?.startup) {
		win.once("ready-to-show", show);
	}
	load(win, playIntro ? { ...query, welcomeSoundtrack: "intro" } : query);
	return win;
}

export function closeOnboardingWindow(): void {
	const win = getOnboardingWindow();
	if (!win) return;
	const contents = win.webContents;
	if (!contents.isCurrentlyAudible()) {
		win.close();
		return;
	}

	// Keep the hidden renderer alive until the soundtrack reaches silence.
	// Release the HUD immediately and bound the wait if the renderer fails to reply.
	const close = () => {
		if (!win.isDestroyed()) win.close();
	};
	const onStopped = (event: Electron.IpcMainEvent) => {
		if (event.senderFrame === contents.mainFrame) close();
	};
	const timeout = setTimeout(close, 3000);
	const ipc = contents.ipc;
	ipc.on("onboarding-soundtrack-stopped", onStopped);
	fadingOnboardingWindows.add(win);
	win.once("closed", () => {
		fadingOnboardingWindows.delete(win);
		clearTimeout(timeout);
		ipc.removeListener("onboarding-soundtrack-stopped", onStopped);
	});
	onboardingWindow = null;
	if (startupOnboarding?.window === win) startupOnboarding = undefined;
	const release = releaseOnboardingExclusivity;
	releaseOnboardingExclusivity = undefined;
	win.hide();
	release?.();
	if (!contents.isDestroyed()) contents.send("onboarding-soundtrack-stop");
}

export function createSourceSelectorWindow(): BrowserWindow {
	const { width, height } = getScreen().getPrimaryDisplay().workAreaSize;

	const win = new BrowserWindow({
		width: 620,
		height: 420,
		minHeight: 350,
		maxHeight: 500,
		x: Math.round((width - 620) / 2),
		y: Math.round((height - 420) / 2),
		frame: false,
		resizable: false,
		alwaysOnTop: true,
		transparent: true,
		show: false,
		...(process.platform !== "darwin" && {
			icon: WINDOW_ICON_PATH,
		}),
		backgroundColor: "#00000000",
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
		},
	});

	win.webContents.on("did-finish-load", () => {
		setTimeout(() => {
			if (!win.isDestroyed()) {
				win.show();
			}
		}, 100);
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=source-selector");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "source-selector" },
		});
	}

	return win;
}

export function createCountdownWindow(): BrowserWindow {
	const primaryDisplay = getScreen().getPrimaryDisplay();
	const { width, height } = primaryDisplay.workAreaSize;

	const windowSize = 200;
	const x = Math.floor((width - windowSize) / 2);
	const y = Math.floor((height - windowSize) / 2);

	const win = new BrowserWindow({
		width: windowSize,
		height: windowSize,
		x: x,
		y: y,
		frame: false,
		transparent: true,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		hasShadow: false,
		focusable: true,
		show: false,
		webPreferences: {
			preload: path.join(electronWindowsDir, "preload.js"),
			nodeIntegration: false,
			contextIsolation: true,
		},
	});

	countdownWindow = win;

	win.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		// Keep Recordly a foreground application so macOS does not temporarily
		// remove its Dock icon while showing the countdown.
		skipTransformProcessType: process.platform === "darwin",
	});

	win.webContents.on("did-finish-load", () => {
		if (!win.isDestroyed()) {
			if (process.platform === "win32") {
				win.showInactive();
				win.moveTop();
			} else {
				win.show();
			}
		}
	});

	win.on("closed", () => {
		if (countdownWindow === win) {
			countdownWindow = null;
		}
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(VITE_DEV_SERVER_URL + "?windowType=countdown");
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: "countdown" },
		});
	}

	return win;
}

export function getCountdownWindow(): BrowserWindow | null {
	return countdownWindow;
}

export function closeCountdownWindow(): void {
	if (countdownWindow && !countdownWindow.isDestroyed()) {
		countdownWindow.close();
		countdownWindow = null;
	}
}

/**
 * Covers every display with a transparent overlay for picking what to record.
 * Each overlay renders the `capture-picker` window and reports back over IPC.
 */
export function createCapturePickerWindows(onClosed: () => void): BrowserWindow[] {
	closeCapturePickerWindows();
	const cursorDisplayId = getScreen().getDisplayNearestPoint(
		getScreen().getCursorScreenPoint(),
	).id;
	capturePickerWindows = getScreen()
		.getAllDisplays()
		.map((display) => {
			const win = new BrowserWindow({
				...display.bounds,
				frame: false,
				transparent: true,
				resizable: false,
				movable: false,
				minimizable: false,
				maximizable: false,
				fullscreenable: false,
				alwaysOnTop: true,
				skipTaskbar: true,
				hasShadow: false,
				enableLargerThanScreen: true,
				show: false,
				backgroundColor: "#00000000",
				...(process.platform === "darwin" ? { type: "panel" as const } : {}),
				webPreferences: {
					preload: path.join(electronWindowsDir, "preload.js"),
					nodeIntegration: false,
					contextIsolation: true,
				},
			});
			// Above the menu bar and the HUD, on every Space and over full-screen apps.
			win.setAlwaysOnTop(true, "screen-saver");
			win.setVisibleOnAllWorkspaces(true, {
				visibleOnFullScreen: true,
				skipTransformProcessType: true,
			});
			win.setBounds(display.bounds);
			// The page paints the app's opaque background before React makes it
			// transparent, so the overlay stays hidden until the picker has painted.
			let shown = false;
			const show = () => {
				if (shown || win.isDestroyed()) return;
				shown = true;
				win.show();
				if (display.id === cursorDisplayId) {
					app.focus({ steal: true });
					win.focus();
				}
			};
			win.webContents.ipc.once("capture-picker-ready", show);
			win.webContents.once("did-finish-load", () => {
				setTimeout(show, CAPTURE_PICKER_READY_TIMEOUT_MS);
			});
			win.on("closed", () => {
				const wasOpen = capturePickerWindows.includes(win);
				capturePickerWindows = capturePickerWindows.filter(
					(candidate) => candidate !== win,
				);
				if (wasOpen) onClosed();
			});

			const query = { windowType: "capture-picker", displayId: String(display.id) };
			if (VITE_DEV_SERVER_URL) {
				win.loadURL(`${VITE_DEV_SERVER_URL}?${new URLSearchParams(query).toString()}`);
			} else {
				win.loadFile(path.join(RENDERER_DIST, "index.html"), { query });
			}
			return win;
		});
	return capturePickerWindows;
}

export function getCapturePickerWindows(): BrowserWindow[] {
	return [...capturePickerWindows];
}

export function closeCapturePickerWindows(): void {
	const windows = capturePickerWindows;
	capturePickerWindows = [];
	for (const win of windows) {
		if (!win.isDestroyed()) win.close();
	}
}

/** Whether a message came from one of the open picker overlays. */
export function isCapturePickerWebContents(contents: WebContents): boolean {
	return capturePickerWindows.some((win) => !win.isDestroyed() && win.webContents === contents);
}

/**
 * Outlines the area being recorded. The outline sits just outside the recorded
 * rectangle and belongs to Recordly, which recordings exclude, so it never shows
 * up in the video.
 */
export function showAreaRecordingBorder(area: {
	x: number;
	y: number;
	width: number;
	height: number;
}): void {
	hideAreaRecordingBorder();
	const outset = 3;
	const win = new BrowserWindow({
		x: Math.round(area.x) - outset,
		y: Math.round(area.y) - outset,
		width: Math.round(area.width) + outset * 2,
		height: Math.round(area.height) + outset * 2,
		frame: false,
		...(process.platform === "win32" ? { roundedCorners: false } : {}),
		transparent: true,
		resizable: false,
		movable: false,
		focusable: false,
		skipTaskbar: true,
		hasShadow: false,
		enableLargerThanScreen: true,
		show: false,
		backgroundColor: "#00000000",
		...(process.platform === "darwin" ? { type: "panel" as const } : {}),
		webPreferences: { nodeIntegration: false, contextIsolation: true },
	});
	win.setIgnoreMouseEvents(true);
	win.setAlwaysOnTop(true, "screen-saver");
	win.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		skipTransformProcessType: true,
	});
	win.setContentProtection(true);
	areaRecordingBorderWindow = win;
	win.on("closed", () => {
		if (areaRecordingBorderWindow === win) areaRecordingBorderWindow = null;
	});

	const outline =
		process.platform === "win32"
			? "border:2px dashed rgba(255,255,255,.95)"
			: "border:2px dashed rgba(255,255,255,.95);box-shadow:0 0 0 1px rgba(0,0,0,.45),inset 0 0 0 1px rgba(0,0,0,.45)";
	const html = `<!DOCTYPE html><html><head><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
div{position:fixed;inset:0;${outline}}
</style></head><body><div></div></body></html>`;
	void win
		.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
		.then(() => {
			if (!win.isDestroyed()) win.showInactive();
		})
		.catch(() => {
			if (!win.isDestroyed()) win.close();
		});
}

export function hideAreaRecordingBorder(): void {
	const win = areaRecordingBorderWindow;
	areaRecordingBorderWindow = null;
	if (win && !win.isDestroyed()) win.close();
}

/** Click-through overlays dim the desktop outside the recording. */
export function showRecordingFocus(target: CaptureArea, otherDisplayIntensity: number): void {
	const hud = getHudOverlayWindow();
	// Windows and X11 stack the transparent HUD over the dimmer. Keep tint
	// beneath its transparent corners and shadow instead of cutting out boxes.
	const protectedAreas =
		process.platform === "darwin" && hud?.isVisible() && !hud.isMinimized()
			? (hudOverlayInteractiveBounds ?? []).map((rect) => ({
					x: rect.left - 8,
					y: rect.top - 8,
					width: rect.right - rect.left + 16,
					height: rect.bottom - rect.top + 16,
				}))
			: [];
	const displays = getScreen()
		.getAllDisplays()
		.map((display) => display.bounds);
	const overlays = displays.flatMap<{
		bounds: CaptureArea;
		shape?: CaptureArea[];
		intensity: number;
	}>((bounds) => {
		const intensity = recordingDisplayDimmerIntensity(bounds, target, otherDisplayIntensity);
		if (intensity === 0) return [];
		const rects = outsideRecordingRects([bounds], target, protectedAreas);
		if (process.platform !== "win32") return rects.map((rect) => ({ bounds: rect, intensity }));
		// Independent HWNDs round at fractional display scaling and overlap.
		// Clip one dimmer to the union of the exterior regions on this display.
		const shape = rects.map((rect) => ({
			...rect,
			x: rect.x - bounds.x,
			y: rect.y - bounds.y,
		}));
		return shape.length ? [{ bounds, shape, intensity }] : [];
	});
	let restackHud = process.platform !== "win32";
	for (let i = 0; i < overlays.length; i++) {
		const { bounds, shape, intensity } = overlays[i];
		const shapeKey = shape && JSON.stringify(shape);
		const previous = recordingFocusWindows[i];
		let win = previous?.window;
		if (!win || win.isDestroyed() || previous.intensity !== intensity) {
			if (win && !win.isDestroyed()) win.close();
			win = new BrowserWindow({
				...bounds,
				frame: false,
				roundedCorners: false,
				transparent: true,
				resizable: false,
				movable: false,
				focusable: false,
				skipTaskbar: true,
				hasShadow: false,
				enableLargerThanScreen: true,
				show: false,
				backgroundColor: "#00000000",
				...(process.platform === "darwin" ? { type: "panel" as const } : {}),
				webPreferences: { nodeIntegration: false, contextIsolation: true },
			});
			win.setIgnoreMouseEvents(true);
			win.setContentProtection(true);
			win.setAlwaysOnTop(
				true,
				process.platform === "win32" ? "screen-saver" : "floating",
				process.platform === "darwin" ? -1 : undefined,
			);
			if (shape) {
				// Windows can constrain a newly created window to the work area.
				win.setBounds(bounds);
				win.setShape(shape);
			}
			win.setVisibleOnAllWorkspaces(true, {
				visibleOnFullScreen: true,
				skipTransformProcessType: true,
			});
			recordingFocusWindows[i] = { window: win, bounds, shapeKey, intensity };
			const created = win;
			void win
				.loadURL(
					`data:text/html;charset=utf-8,${encodeURIComponent(`<!DOCTYPE html><html style="margin:0;height:100%;background:rgba(0,0,0,${intensity / 100})"><body style="margin:0"></body></html>`)}`,
				)
				.then(() => {
					if (!created.isDestroyed() && recordingFocusWindows[i]?.window === created) {
						created.showInactive();
						created.setIgnoreMouseEvents(true);
						raiseHudAboveRecordingFocus();
					}
				})
				.catch(() => {
					if (!created.isDestroyed()) created.close();
				});
		} else {
			const old = previous.bounds;
			const moved =
				old.x !== bounds.x ||
				old.y !== bounds.y ||
				old.width !== bounds.width ||
				old.height !== bounds.height;
			const shapeChanged = previous.shapeKey !== shapeKey;
			// The Windows bounds poll still follows a moving target. A stationary
			// target needs no native window updates or HUD restacking.
			if (shape && !moved && !shapeChanged && win.isVisible()) continue;
			if (moved) {
				win.setBounds(bounds);
				previous.bounds = bounds;
			}
			if (shape && (moved || shapeChanged)) {
				win.setShape(shape);
				previous.shapeKey = shapeKey;
			}
			// Keep the dimmer above the selected window without stealing focus.
			if (process.platform === "win32") win.setAlwaysOnTop(true, "screen-saver");
			if (!win.isVisible() && !win.webContents.isLoadingMainFrame()) win.showInactive();
			win.setIgnoreMouseEvents(true);
			restackHud = true;
		}
	}
	for (const { window } of recordingFocusWindows.splice(overlays.length))
		if (!window.isDestroyed()) window.close();
	if (restackHud) raiseHudAboveRecordingFocus();
}

function raiseHudAboveRecordingFocus() {
	if (capturePickerWindows.some((win) => !win.isDestroyed())) return;
	const hud = getHudOverlayWindow();
	if (hud?.isVisible() && !hud.isMinimized()) hud.moveTop();
}

export function hideRecordingFocus(): void {
	const windows = recordingFocusWindows;
	recordingFocusWindows = [];
	for (const { window } of windows) if (!window.isDestroyed()) window.close();
}
