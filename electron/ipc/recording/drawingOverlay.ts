import { BrowserWindow, globalShortcut, screen } from "electron";
import type { DrawingStroke } from "../../../src/shared/drawingStrokes";
import {
	getCursorCaptureElapsedMs,
	isCursorCapturePaused,
	projectScreenPoint,
	setRecordingDrawings,
	snapshotCursorCaptureClock,
} from "../cursor/telemetry";
import { selectedSource } from "../state";
import { convertOverlayStrokes, type ProjectedStroke } from "./drawingOverlayConversion";
import { buildDrawingOverlayHtml } from "./drawingOverlayPage";

const accelerator = "CommandOrControl+Alt+D";
const SYNC_INTERVAL_MS = 250;
const PUSH_PREFIX = "recordly-draw:";

interface Board {
	origin: { x: number; y: number };
	size: { width: number; height: number };
	raw: unknown;
	history: ProjectedStroke[];
}

interface OverlaySession extends Board {
	window: BrowserWindow;
	timer: ReturnType<typeof setInterval>;
}

interface ClosedBoard {
	strokes: DrawingStroke[];
	pending?: Board & {
		sourceId: string | undefined;
		closeAtMs: number;
		toElapsedMs: (at: number) => number;
	};
}

let shortcutRegistered = false;
let session: OverlaySession | null = null;
let closedBoards: ClosedBoard[] = [];

function convertSession(
	active: Board,
	closeAtMs: number,
	toElapsedMs: (at: number) => number = getCursorCaptureElapsedMs,
	normalizePoint = projectScreenPoint,
) {
	return convertOverlayStrokes(
		active.raw,
		{
			displayOrigin: active.origin,
			displaySize: active.size,
			normalizePoint,
			toElapsedMs,
			closeAtMs,
		},
		active.history,
	);
}

function projectClosedBoard(board: ClosedBoard) {
	const { pending } = board;
	if (!pending || pending.sourceId !== selectedSource?.id) return;
	let missing = false;
	board.strokes = convertSession(pending, pending.closeAtMs, pending.toElapsedMs, (point) => {
		const projected = projectScreenPoint(point);
		if (!projected) missing = true;
		return projected;
	});
	if (!missing) delete board.pending;
}

function mirrorBoards() {
	const strokes = closedBoards.flatMap((board) => board.strokes);
	if (session) strokes.push(...convertSession(session, Date.now()));
	setRecordingDrawings(strokes);
}

/** Called only for the current recording's verified window bounds. */
export function retryPendingDrawings() {
	if (!closedBoards.some((board) => board.pending)) return;
	for (const board of closedBoards) projectClosedBoard(board);
	mirrorBoards();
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
		mirrorBoards();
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
	// Retain only the data needed for recovery, never the closed BrowserWindow.
	const { origin, size, raw, history } = active;
	const board: ClosedBoard = {
		strokes: [],
		pending: {
			origin,
			size,
			raw,
			history,
			sourceId: selectedSource?.id,
			closeAtMs: Date.now(),
			toElapsedMs: snapshotCursorCaptureClock(),
		},
	};
	projectClosedBoard(board);
	closedBoards.push(board);
	mirrorBoards();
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
		mirrorBoards();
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
		closedBoards = [];
		return;
	}

	closedBoards = [];
	try {
		shortcutRegistered = globalShortcut.register(accelerator, toggleDrawingOverlay);
		if (!shortcutRegistered)
			console.warn(`Could not register drawing shortcut ${accelerator}.`);
	} catch (error) {
		console.warn(`Could not register drawing shortcut ${accelerator}:`, error);
	}
}
