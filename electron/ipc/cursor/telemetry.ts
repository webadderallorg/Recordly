import fs from "node:fs/promises";
import { isCursorVisualType } from "../../../src/shared/cursorVisualTypes";
import {
	isCommand,
	isStandaloneCommand,
	type ShortcutMarker,
} from "../../../src/shared/recordingShortcuts";
import {
	CURSOR_SAMPLE_INTERVAL_MS,
	CURSOR_TELEMETRY_VERSION,
	MAX_CURSOR_SAMPLES,
} from "../constants";
import {
	isLikelyLinuxWaylandSession,
	LINUX_PORTAL_SCREEN_SOURCE_ID,
} from "../register/sourceMapping";
import { getSourceArea } from "../sourceArea";
import {
	activeCursorSamples,
	currentCursorVisualType,
	cursorCaptureAccumulatedPausedMs,
	cursorCaptureInterval,
	cursorCapturePauseStartedAtMs,
	cursorCaptureStartTimeMs,
	isCursorCaptureActive,
	linuxCursorScreenPoint,
	pendingCursorSamples,
	portalDisplayId,
	selectedSource,
	selectedWindowBounds,
	setActiveCursorSamples,
	setCursorCaptureAccumulatedPausedMs,
	setCursorCaptureInterval,
	setCursorCapturePauseStartedAtMs,
	setPendingCursorSamples,
	windowsNativeCaptureActive,
	windowsWindowCaptureSize,
} from "../state";
import type { CursorInteractionType, CursorTelemetryPoint, CursorVisualType } from "../types";
import { getScreen, getTelemetryPathForVideo } from "../utils";
import { isRecordingMarkerSample } from "./recordingMarker";

let activeRecordingMarkers: CursorTelemetryPoint[] = [];

export function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

export function normalizeCursorTelemetrySamples(rawSamples: unknown): CursorTelemetryPoint[] {
	const samples = Array.isArray(rawSamples)
		? rawSamples
		: Array.isArray((rawSamples as { samples?: unknown[] } | null | undefined)?.samples)
			? ((rawSamples as { samples: unknown[] }).samples ?? [])
			: [];
	let pointerCount = 0;

	return samples
		.filter(
			(sample: Partial<CursorTelemetryPoint> | null) =>
				isRecordingMarkerSample(sample) ||
				typeof sample?.cursorVisible === "boolean" ||
				pointerCount++ < MAX_CURSOR_SAMPLES,
		)
		.filter((sample: unknown) => Boolean(sample && typeof sample === "object"))
		.map((sample: unknown) => {
			const point = sample as Partial<CursorTelemetryPoint>;
			if (
				point.shortcut &&
				isCommand(point.shortcut.command) &&
				(isStandaloneCommand(point.shortcut.command)
					? point.shortcut.primary === "None"
					: point.shortcut.primary === "Ctrl" || point.shortcut.primary === "Cmd") &&
				typeof point.timeMs === "number" &&
				Number.isFinite(point.timeMs) &&
				point.timeMs >= 0
			)
				return {
					timeMs: point.timeMs,
					cx: 0.5,
					cy: 0.5,
					shortcut: { command: point.shortcut.command, primary: point.shortcut.primary },
				} satisfies CursorTelemetryPoint;
			return {
				timeMs:
					typeof point.timeMs === "number" && Number.isFinite(point.timeMs)
						? Math.max(0, point.timeMs)
						: 0,
				cx:
					typeof point.cx === "number" && Number.isFinite(point.cx)
						? clamp(point.cx, 0, 1)
						: 0.5,
				cy:
					typeof point.cy === "number" && Number.isFinite(point.cy)
						? clamp(point.cy, 0, 1)
						: 0.5,
				interactionType:
					point.interactionType === "click" ||
					point.interactionType === "double-click" ||
					point.interactionType === "right-click" ||
					point.interactionType === "middle-click" ||
					point.interactionType === "move" ||
					point.interactionType === "mouseup" ||
					point.interactionType === "manual-zoom" ||
					point.interactionType === "mistake-marker"
						? point.interactionType
						: undefined,
				...(point.mouseButton === 1 || point.mouseButton === 2 || point.mouseButton === 3
					? { mouseButton: point.mouseButton }
					: {}),
				cursorType: isCursorVisualType(point.cursorType) ? point.cursorType : undefined,
				...(typeof point.cursorVisible === "boolean"
					? { cursorVisible: point.cursorVisible }
					: {}),
			};
		})
		.sort((a, b) => a.timeMs - b.timeMs);
}

export async function writeCursorTelemetry(videoPath: string, samples: unknown) {
	const telemetryPath = getTelemetryPathForVideo(videoPath);
	const normalizedSamples = normalizeCursorTelemetrySamples(samples);

	if (normalizedSamples.length === 0) {
		await fs.rm(telemetryPath, { force: true });
		return normalizedSamples;
	}

	await fs.writeFile(
		telemetryPath,
		JSON.stringify({ version: CURSOR_TELEMETRY_VERSION, samples: normalizedSamples }, null, 2),
		"utf-8",
	);

	return normalizedSamples;
}

export function stopCursorCapture() {
	if (cursorCaptureInterval) {
		clearTimeout(cursorCaptureInterval);
		setCursorCaptureInterval(null);
	}
}

export function clearActiveCursorTelemetry() {
	setActiveCursorSamples([]);
	activeRecordingMarkers = [];
}

let lastResumeMs = 0;
export function resetCursorCaptureClock() {
	lastResumeMs = 0;
	setCursorCaptureAccumulatedPausedMs(0);
	setCursorCapturePauseStartedAtMs(null);
}

export function isCursorCapturePaused() {
	return cursorCapturePauseStartedAtMs !== null;
}

function releaseHeldCursorButtons(timeMs: number) {
	const held = new Set<1 | 2 | 3>();
	for (const sample of activeCursorSamples) {
		if (sample.interactionType === "mouseup") {
			if (sample.mouseButton) held.delete(sample.mouseButton);
			else held.clear();
		} else if (sample.mouseButton && sample.interactionType !== "move") {
			held.add(sample.mouseButton);
		}
	}
	const last = activeCursorSamples[activeCursorSamples.length - 1];
	if (last)
		for (const button of held) {
			pushCursorSample(last.cx, last.cy, timeMs, "mouseup", last.cursorType, button);
		}
}

export function pauseCursorCapture(pausedAtMs: number) {
	if (cursorCapturePauseStartedAtMs !== null) {
		return;
	}

	releaseHeldCursorButtons(getCursorCaptureElapsedMs(pausedAtMs));
	setCursorCapturePauseStartedAtMs(pausedAtMs);
}

export function pauseCursorCaptureAtBoundary(pausedAtMs: number) {
	if (cursorCapturePauseStartedAtMs !== null) {
		return;
	}

	const pausedElapsedMs = getCursorCaptureElapsedMs(pausedAtMs);
	setActiveCursorSamples(
		activeCursorSamples.filter((sample) => sample.timeMs <= pausedElapsedMs),
	);
	activeRecordingMarkers = activeRecordingMarkers.filter(
		(marker) => marker.timeMs <= pausedElapsedMs,
	);
	releaseHeldCursorButtons(getCursorCaptureElapsedMs(pausedAtMs));
	setCursorCapturePauseStartedAtMs(pausedAtMs);
}

export function resumeCursorCapture(resumedAtMs: number) {
	if (cursorCapturePauseStartedAtMs === null) {
		return;
	}

	lastResumeMs = resumedAtMs;
	const pauseDurationMs = Math.max(0, resumedAtMs - cursorCapturePauseStartedAtMs);
	setCursorCaptureAccumulatedPausedMs(cursorCaptureAccumulatedPausedMs + pauseDurationMs);
	setCursorCapturePauseStartedAtMs(null);
}

export function getCursorCaptureElapsedMs(nowMs = Date.now()) {
	if (!Number.isFinite(cursorCaptureStartTimeMs) || cursorCaptureStartTimeMs <= 0) {
		return 0;
	}

	const safeNowMs = Math.max(cursorCaptureStartTimeMs, nowMs);
	const activePauseDurationMs =
		cursorCapturePauseStartedAtMs === null
			? 0
			: Math.max(0, safeNowMs - cursorCapturePauseStartedAtMs);

	return Math.max(
		0,
		safeNowMs -
			cursorCaptureStartTimeMs -
			Math.max(0, cursorCaptureAccumulatedPausedMs) -
			activePauseDurationMs,
	);
}

function getFreshLinuxCursor(nowMs = Date.now()) {
	const cached = process.platform === "linux" ? linuxCursorScreenPoint : null;
	return cached && nowMs - cached.updatedAt <= 1000 ? cached : null;
}

/**
 * The cursor in DIP. Electron cannot read the global pointer on Wayland, so
 * there the interaction capture's position is the only one that moves.
 */
export function getCursorScreenPoint() {
	const cached = getFreshLinuxCursor();
	return cached?.space === "dip"
		? { x: cached.x, y: cached.y }
		: getScreen().getCursorScreenPoint();
}

// Newly opened evdev descriptors use CLOCK_REALTIME. Compare the
// occurrence time, since a queued read may complete after resume.
export function isCurrentWaylandEvent(eventMs: number) {
	return !isCursorCapturePaused() && eventMs >= Math.max(cursorCaptureStartTimeMs, lastResumeMs);
}

function capturedDisplay() {
	const portal = selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID;

	const id = portal ? portalDisplayId : selectedSource?.display_id;
	if (!id) return null;
	const displays = getScreen().getAllDisplays();
	return displays.find((d) => d.id === Number(id)) ?? null;
}

export function isWaylandPressInCapture() {
	const cursor = getFreshLinuxCursor();
	if (cursor?.space !== "dip" || cursor.updatedAt < lastResumeMs) return false;
	if (!selectedSource?.id?.startsWith("screen:")) return true;
	const display = capturedDisplay();
	if (!display) return false;
	const { x, y, width, height } = display.bounds;
	return cursor.x >= x && cursor.y >= y && cursor.x < x + width && cursor.y < y + height;
}

export function releaseWaylandButton(button: 1 | 2 | 3, eventMs: number) {
	const timeMs = getCursorCaptureElapsedMs(eventMs);
	const point = getFreshLinuxCursor()?.space === "dip" ? getNormalizedCursorPoint() : null;
	if (point) {
		pushCursorSample(point.cx, point.cy, timeMs, "mouseup", undefined, button);
		return;
	}
	// An IPC failure is not movement to the origin. End the hold at the
	// recorded press location if no valid endpoint is available.
	for (let i = activeCursorSamples.length - 1; i >= 0; i--) {
		const press = activeCursorSamples[i];
		if (press.mouseButton !== button || press.timeMs > timeMs) continue;
		if (press.interactionType !== "mouseup")
			pushCursorSample(press.cx, press.cy, timeMs, "mouseup", undefined, button);
		break;
	}
}

function usingHyprlandPointer() {
	return (
		process.platform === "linux" &&
		Boolean(process.env.HYPRLAND_INSTANCE_SIGNATURE) &&
		isLikelyLinuxWaylandSession(process.env)
	);
}

export function getNormalizedCursorPoint() {
	if (usingHyprlandPointer() && !isWaylandPressInCapture()) return null;
	const screen = getScreen();
	const screenCursor = getCursorScreenPoint();
	const isWindowSource = selectedSource?.id?.startsWith("window:") === true;
	if (isWindowSource && process.platform === "win32" && windowsNativeCaptureActive) {
		const captureSize = windowsWindowCaptureSize;
		const hasCaptureSize = captureSize && captureSize.sourceId === selectedSource?.id;
		const physicalOrigin =
			(hasCaptureSize ? captureSize.physicalOrigin : undefined) ??
			selectedWindowBounds?.physicalOrigin;
		if (physicalOrigin && hasCaptureSize) {
			const pixel = screen.dipToScreenPoint(screenCursor);
			return {
				cx: clamp((pixel.x - physicalOrigin.x) / captureSize.width, 0, 1),
				cy: clamp((pixel.y - physicalOrigin.y) / captureSize.height, 0, 1),
			};
		}
		if (!selectedWindowBounds) return null;
	}

	// Areas are fixed rectangles, so they normalize like a window that never moves.
	const windowBounds = isWindowSource ? selectedWindowBounds : getSourceArea(selectedSource);
	if (windowBounds) {
		const primarySf =
			process.platform !== "darwin" ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
		const linuxCursor = getFreshLinuxCursor();
		const cursor =
			linuxCursor?.space === "x11-root"
				? { x: linuxCursor.x / primarySf, y: linuxCursor.y / primarySf }
				: screenCursor;
		const sf =
			process.platform === "win32" || process.platform === "darwin"
				? 1
				: getScreen().getDisplayNearestPoint({
						x: windowBounds.x / primarySf,
						y: windowBounds.y / primarySf,
					}).scaleFactor || 1;
		const width = Math.max(1, windowBounds.width / sf);
		const height = Math.max(1, windowBounds.height / sf);

		return {
			cx: clamp((cursor.x - windowBounds.x / sf) / width, 0, 1),
			cy: clamp((cursor.y - windowBounds.y / sf) / height, 0, 1),
		};
	}

	const sourceDisplay = capturedDisplay();
	// A portal selection can be opaque. Never jump between monitors based
	// on pointer position when we cannot identify the recorded monitor.
	if (
		!sourceDisplay &&
		selectedSource?.id === LINUX_PORTAL_SCREEN_SOURCE_ID &&
		process.platform === "linux" &&
		process.env.HYPRLAND_INSTANCE_SIGNATURE
	)
		return null;
	const display = sourceDisplay ?? screen.getDisplayNearestPoint(screenCursor);
	const bounds = display.bounds;
	const width = Math.max(1, bounds.width);
	const height = Math.max(1, bounds.height);

	const cx = clamp((screenCursor.x - bounds.x) / width, 0, 1);
	const cy = clamp((screenCursor.y - bounds.y) / height, 0, 1);
	return { cx, cy };
}

export function getHookCursorScreenPoint(
	event:
		| {
				x?: number;
				y?: number;
				data?: { x?: number; y?: number; screenX?: number; screenY?: number };
				screenX?: number;
				screenY?: number;
		  }
		| null
		| undefined,
): { x: number; y: number } | null {
	const rawX = event?.x ?? event?.data?.x ?? event?.screenX ?? event?.data?.screenX;
	const rawY = event?.y ?? event?.data?.y ?? event?.screenY ?? event?.data?.screenY;

	if (
		typeof rawX !== "number" ||
		!Number.isFinite(rawX) ||
		typeof rawY !== "number" ||
		!Number.isFinite(rawY)
	) {
		return null;
	}

	return { x: rawX, y: rawY };
}

export function pushCursorSample(
	cx: number,
	cy: number,
	timeMs: number,
	interactionType: CursorInteractionType = "move",
	cursorType?: CursorVisualType,
	mouseButton?: 1 | 2 | 3,
) {
	// evdev batches can arrive after a newer cursor sample.
	let index = activeCursorSamples.length;
	while (index > 0 && activeCursorSamples[index - 1].timeMs > timeMs) index--;
	activeCursorSamples.splice(index, 0, {
		timeMs: Math.max(0, timeMs),
		cx,
		cy,
		interactionType,
		cursorType: cursorType ?? currentCursorVisualType,
		...(mouseButton ? { mouseButton } : {}),
	} as CursorTelemetryPoint);

	if (activeCursorSamples.length > MAX_CURSOR_SAMPLES) {
		activeCursorSamples.shift();
	}
}

export function sampleCursorPoint() {
	const point = getNormalizedCursorPoint();
	if (!point) return;
	pushCursorSample(point.cx, point.cy, getCursorCaptureElapsedMs(), "move");
}

export function captureShortcut(
	command: unknown,
	platformModifier: Exclude<ShortcutMarker["primary"], "None">,
) {
	if (
		!isCursorCaptureActive ||
		isCursorCapturePaused() ||
		!isCommand(command) ||
		activeRecordingMarkers.length >= 10000
	)
		return;
	const timeMs = getCursorCaptureElapsedMs();
	const primary = isStandaloneCommand(command) ? "None" : platformModifier;
	const last = activeRecordingMarkers[activeRecordingMarkers.length - 1];
	if (last?.shortcut?.command === command && timeMs - last.timeMs < 250) return;
	activeRecordingMarkers.push({ timeMs, cx: 0.5, cy: 0.5, shortcut: { command, primary } });
}

export function captureRecordingZoomMarker(nowMs = Date.now()) {
	if (!isCursorCaptureActive || isCursorCapturePaused()) return false;
	// Manual markers are intentional, even without a usable pointer.
	const point =
		getNormalizedCursorPoint() ?? (usingHyprlandPointer() ? { cx: 0.5, cy: 0.5 } : null);
	if (!point) return false;
	activeRecordingMarkers.push({
		...point,
		timeMs: getCursorCaptureElapsedMs(nowMs),
		interactionType: "manual-zoom",
	});
	return true;
}

export function snapshotBrowserCursor() {
	releaseHeldCursorButtons(getCursorCaptureElapsedMs());
	return [...activeCursorSamples, ...activeRecordingMarkers];
}

/** Marks the current recording time as a mistake the editor can offer to cut. */
export function captureRecordingMistakeMarker(nowMs = Date.now()) {
	if (!isCursorCaptureActive || isCursorCapturePaused()) return false;
	activeRecordingMarkers.push({
		cx: 0.5,
		cy: 0.5,
		timeMs: getCursorCaptureElapsedMs(nowMs),
		interactionType: "mistake-marker",
	});
	return true;
}

export async function persistPendingCursorTelemetry(videoPath: string) {
	const snapshot = pendingCursorSamples;
	await persistCursorSnapshot(videoPath, snapshot);
	if (snapshot === pendingCursorSamples) setPendingCursorSamples([]);
}
export async function persistCursorSnapshot(
	videoPath: string,
	samples: readonly CursorTelemetryPoint[],
) {
	const telemetryPath = getTelemetryPathForVideo(videoPath);
	if (samples.length > 0) {
		await fs.writeFile(
			telemetryPath,
			JSON.stringify(
				{
					version: CURSOR_TELEMETRY_VERSION,
					samples: [...samples].sort((a, b) => a.timeMs - b.timeMs),
				},
				null,
				2,
			),
			"utf-8",
		);
	}
}

export function snapshotCursorTelemetryForPersistence() {
	if (activeCursorSamples.length === 0 && activeRecordingMarkers.length === 0) {
		return;
	}

	if (pendingCursorSamples.length === 0) {
		setPendingCursorSamples([...activeCursorSamples, ...activeRecordingMarkers]);
		return;
	}

	let lastPendingPointerMs = -1;
	const pendingMarkers = new Set<CursorTelemetryPoint>();
	for (const sample of pendingCursorSamples) {
		if (isRecordingMarkerSample(sample)) pendingMarkers.add(sample);
		else lastPendingPointerMs = sample.timeMs;
	}
	setPendingCursorSamples([
		...pendingCursorSamples,
		...activeCursorSamples.filter((sample) => sample.timeMs > lastPendingPointerMs),
		...activeRecordingMarkers.filter((marker) => !pendingMarkers.has(marker)),
	]);
}

export function startCursorSampling() {
	stopCursorCapture();

	// Use recursive setTimeout with drift compensation instead of setInterval.
	// Under CPU load setInterval bunches or skips callbacks, creating large gaps
	// in telemetry data.  This approach measures wall-clock drift each tick and
	// adjusts the next delay so samples stay close to the target interval.
	let nextExpectedMs = Date.now() + CURSOR_SAMPLE_INTERVAL_MS;

	const tick = () => {
		if (isCursorCaptureActive && !isCursorCapturePaused()) {
			sampleCursorPoint();
		}

		const now = Date.now();
		const drift = now - nextExpectedMs;
		nextExpectedMs += CURSOR_SAMPLE_INTERVAL_MS;

		// If we fell behind by more than one full interval, reset the baseline
		// so we don't try to "catch up" with a burst of rapid samples.
		if (drift > CURSOR_SAMPLE_INTERVAL_MS) {
			nextExpectedMs = now + CURSOR_SAMPLE_INTERVAL_MS;
		}

		const delay = Math.max(1, nextExpectedMs - now);
		setCursorCaptureInterval(setTimeout(tick, delay));
	};

	setCursorCaptureInterval(setTimeout(tick, CURSOR_SAMPLE_INTERVAL_MS));
}

export { CURSOR_SAMPLE_INTERVAL_MS } from "../constants";
// Re-export for consumers that use it from this module
export { getTelemetryPathForVideo } from "../utils";
