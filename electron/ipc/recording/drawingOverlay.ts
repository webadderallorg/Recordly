import { BrowserWindow, globalShortcut, screen } from "electron";
import type { DrawingStroke } from "../../../src/shared/drawingStrokes";
import {
	getCursorCaptureElapsedMs,
	isCursorCapturePaused,
	projectScreenPoint,
	setRecordingDrawings,
} from "../cursor/telemetry";
import { convertOverlayStrokes, type ProjectedStroke } from "./drawingOverlayConversion";
import { buildDrawingOverlayHtml } from "./drawingOverlayPage";

const accelerator = "CommandOrControl+Alt+D";
const SYNC_INTERVAL_MS = 250;
const PUSH_PREFIX = "recordly-draw:";

interface OverlaySession {
	window: BrowserWindow;
	origin: { x: number; y: number };
	size: { width: number; height: number };
	raw: unknown;
	history: ProjectedStroke[];
	timer: ReturnType<typeof setInterval>;
}

let shortcutRegistered = false;
let session: OverlaySession | null = null;
let finishedStrokes: DrawingStroke[] = [];

function convertSession(active: OverlaySession, closeAtMs: number) {
	return convertOverlayStrokes(
		active.raw,
		{
			displayOrigin: active.origin,
			displaySize: active.size,
			normalizePoint: (point) =>
				projectScreenPoint(point) ?? {
					cx: (point.x - active.origin.x) / active.size.width,
					cy: (point.y - active.origin.y) / active.size.height,
				},
			toElapsedMs: getCursorCaptureElapsedMs,
			closeAtMs,
		},
		active.history,
	);
}

/** Mirror the board into the recording telemetry so a stop never has to wait for the page. */
async function syncStrokes() {
	const active = session;
	if (!active || active.window.isDestroyed()) return;
	// Pausing shifts the recording clock, so strokes drawn so far are committed now
	// instead of being converted again after a resume.
	if (isCursorCapturePaused()) {
		closeDrawingOverlay();
		return;
	}
	try {
		const previous = active.raw;
		const snapshot = await active.window.webContents.executeJavaScript(
			"window.__recordlyDraw ? window.__recordlyDraw.snapshot() : []",
		);
		// A live push or a newer poll can overtake the snapshot.
		if (active.raw !== previous) return;
		active.raw = snapshot;
	} catch {
		return;
	}
	if (session === active && !isCursorCapturePaused()) {
		setRecordingDrawings([...finishedStrokes, ...convertSession(active, Date.now())]);
	}
}

/**
 * Take the board down. Strokes still visible are removed now, so they leave the
 * video when draw mode ends. Synchronous on purpose: stopping a recording
 * persists telemetry right after this runs, using the last mirrored strokes.
 */
export function closeDrawingOverlay() {
	const active = session;
	if (!active) return;
	session = null;
	clearInterval(active.timer);
	finishedStrokes = [...finishedStrokes, ...convertSession(active, Date.now())];
	setRecordingDrawings(finishedStrokes);
	if (!active.window.isDestroyed()) active.window.destroy();
}

async function openDrawingOverlay() {
	if (session) return;
	const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
	const { x, y, width, height } = display.bounds;
	const window = new BrowserWindow({
		x,
		y,
		width,
		height,
		frame: false,
		transparent: true,
		hasShadow: false,
		resizable: false,
		movable: false,
		skipTaskbar: true,
		enableLargerThanScreen: true,
		show: false,
		backgroundColor: "#00000000",
		...(process.platform === "darwin" ? { type: "panel" as const } : {}),
		webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
	});
	// The editor renders the strokes, so keep this window out of the capture.
	window.setContentProtection(true);
	window.setAlwaysOnTop(true, "screen-saver");
	window.setVisibleOnAllWorkspaces(true, {
		visibleOnFullScreen: true,
		skipTransformProcessType: true,
	});
	window.webContents.on("before-input-event", (event, input) => {
		if (input.type === "keyDown" && input.key === "Escape") {
			event.preventDefault();
			closeDrawingOverlay();
		}
	});
	window.webContents.on("console-message", (event) => {
		const message = (event as unknown as { message?: unknown }).message;
		if (typeof message !== "string" || !message.startsWith(PUSH_PREFIX)) return;
		const active = session;
		if (!active || active.window !== window) return;
		try {
			active.raw = JSON.parse(message.slice(PUSH_PREFIX.length));
		} catch {
			return;
		}
		setRecordingDrawings([...finishedStrokes, ...convertSession(active, Date.now())]);
	});
	window.on("closed", () => {
		if (session?.window === window) closeDrawingOverlay();
	});

	const timer = setInterval(() => void syncStrokes(), SYNC_INTERVAL_MS);
	session = { window, origin: { x, y }, size: { width, height }, raw: [], history: [], timer };
	try {
		await window.loadURL(
			`data:text/html;charset=utf-8,${encodeURIComponent(buildDrawingOverlayHtml())}`,
		);
		if (window.isDestroyed() || session?.window !== window) return;
		window.show();
		window.focus();
	} catch (error) {
		console.warn("Could not open the drawing overlay:", error);
		closeDrawingOverlay();
	}
}

export function toggleDrawingOverlay() {
	if (session) closeDrawingOverlay();
	else if (!isCursorCapturePaused()) void openDrawingOverlay();
}

/** Draw mode is only available while a recording is running. */
export function setRecordingDrawingShortcutActive(active: boolean, available = true) {
	if (active && !available) active = false;
	if (active === shortcutRegistered) return;
	if (!active) {
		globalShortcut.unregister(accelerator);
		shortcutRegistered = false;
		closeDrawingOverlay();
		finishedStrokes = [];
		return;
	}

	finishedStrokes = [];
	try {
		shortcutRegistered = globalShortcut.register(accelerator, toggleDrawingOverlay);
		if (!shortcutRegistered)
			console.warn(`Could not register drawing shortcut ${accelerator}.`);
	} catch (error) {
		console.warn(`Could not register drawing shortcut ${accelerator}:`, error);
	}
}
