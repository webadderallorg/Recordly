import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ensureNativeWindowListBinary } from "../paths/binaries";
import {
	cachedNativeMacWindowSources,
	cachedNativeMacWindowSourcesAtMs,
	interactionCaptureCleanup,
	selectedSource,
	setCachedNativeMacWindowSources,
	setCachedNativeMacWindowSourcesAtMs,
	setInteractionCaptureCleanup,
	setSelectedWindowBounds,
	setWindowBoundsCaptureInterval,
	type TrackedWindowBounds,
	windowBoundsCaptureInterval,
	windowsWindowCaptureSize,
} from "../state";
import type { NativeMacWindowSource, SelectedSource, WindowBounds } from "../types";
import { parseWindowId } from "../utils";
import { resolveWindowsWindowBounds } from "../windowsWindowControl";

const execFileAsync = promisify(execFile);
let pendingMacWindowSources: Promise<NativeMacWindowSource[] | null> | undefined;

export async function getNativeMacWindowSources(options?: {
	maxAgeMs?: number;
	requireFresh?: boolean;
}) {
	if (process.platform !== "darwin") {
		return [] as NativeMacWindowSource[];
	}

	const maxAgeMs = options?.maxAgeMs ?? 5000;
	const now = Date.now();
	if (
		!options?.requireFresh &&
		cachedNativeMacWindowSources &&
		now - cachedNativeMacWindowSourcesAtMs < maxAgeMs
	) {
		return cachedNativeMacWindowSources;
	}

	pendingMacWindowSources ??= loadMacWindowSources().finally(() => {
		pendingMacWindowSources = undefined;
	});
	// Share the helper request, never the caller's fallback policy. A picker can
	// show cached windows after failure, but drawings permanently cache their projection.
	const entries = await pendingMacWindowSources;
	return entries ?? (options?.requireFresh ? [] : (cachedNativeMacWindowSources ?? []));
}

async function loadMacWindowSources(): Promise<NativeMacWindowSource[] | null> {
	try {
		const binaryPath = await ensureNativeWindowListBinary();
		const { stdout } = await execFileAsync(binaryPath, [], {
			timeout: 30000,
			maxBuffer: 10 * 1024 * 1024,
		});

		const parsed = JSON.parse(stdout);
		if (!Array.isArray(parsed)) {
			return [];
		}

		const entries = parsed.filter((entry: unknown): entry is NativeMacWindowSource => {
			if (!entry || typeof entry !== "object") {
				return false;
			}

			const candidate = entry as Partial<NativeMacWindowSource>;
			return typeof candidate.id === "string" && typeof candidate.name === "string";
		});

		setCachedNativeMacWindowSources(entries);
		setCachedNativeMacWindowSourcesAtMs(Date.now());
		return entries;
	} catch {
		return null;
	}
}

/** On-screen windows ordered front to back, for finding the window under a point. */
export async function getNativeMacWindowsFrontToBack(options?: {
	strict?: boolean;
}): Promise<NativeMacWindowSource[]> {
	if (process.platform !== "darwin") {
		return [];
	}

	try {
		const binaryPath = await ensureNativeWindowListBinary();
		// A stalled helper must never cause a cached window to win hit testing.
		// Give a fresh process one attempt within the original ten-second budget.
		const list = () =>
			execFileAsync(binaryPath, ["--z-order"], {
				timeout: 5000,
				maxBuffer: 10 * 1024 * 1024,
			});
		const { stdout } = await list().catch((error) => {
			if (error?.killed || error?.code === "ETIMEDOUT") return list();
			throw error;
		});
		const parsed: unknown = JSON.parse(stdout);
		if (!Array.isArray(parsed)) {
			if (options?.strict) throw new Error("Unable to read window positions.");
			return [];
		}
		return parsed.filter(
			(entry): entry is NativeMacWindowSource =>
				Boolean(entry) &&
				typeof entry === "object" &&
				typeof (entry as NativeMacWindowSource).id === "string",
		);
	} catch (error) {
		if (options?.strict)
			throw new Error(
				"Unable to detect windows. Check screen recording permission and try again.",
			);
		console.warn("Failed to list windows front to back:", error);
		return [];
	}
}

export function getWindowBoundsFromNativeSource(
	source?: NativeMacWindowSource | WindowBounds | null,
): WindowBounds | null {
	if (!source) {
		return null;
	}

	const { x, y, width, height } = source;
	if (
		typeof x !== "number" ||
		!Number.isFinite(x) ||
		typeof y !== "number" ||
		!Number.isFinite(y) ||
		typeof width !== "number" ||
		!Number.isFinite(width) ||
		typeof height !== "number" ||
		!Number.isFinite(height)
	) {
		return null;
	}

	if (width <= 0 || height <= 0) {
		return null;
	}

	return { x, y, width, height };
}

export async function resolveMacWindowBounds(
	source: SelectedSource,
	options?: { requireFresh?: boolean },
): Promise<WindowBounds | null> {
	const windowId = parseWindowId(source.id);
	if (!windowId) {
		return null;
	}

	try {
		const nativeSources = await getNativeMacWindowSources({
			maxAgeMs: 250,
			requireFresh: options?.requireFresh,
		});
		const matchedSource = nativeSources.find((entry) => parseWindowId(entry.id) === windowId);
		return getWindowBoundsFromNativeSource(matchedSource);
	} catch {
		return null;
	}
}

export function parseXwininfoBounds(stdout: string): WindowBounds | null {
	const absX = stdout.match(/Absolute upper-left X:\s+(-?\d+)/);
	const absY = stdout.match(/Absolute upper-left Y:\s+(-?\d+)/);
	const width = stdout.match(/Width:\s+(\d+)/);
	const height = stdout.match(/Height:\s+(\d+)/);

	if (!absX || !absY || !width || !height) {
		return null;
	}

	return {
		x: Number.parseInt(absX[1], 10),
		y: Number.parseInt(absY[1], 10),
		width: Number.parseInt(width[1], 10),
		height: Number.parseInt(height[1], 10),
	};
}

export async function resolveLinuxWindowBounds(
	source: SelectedSource,
): Promise<WindowBounds | null> {
	const windowId = parseWindowId(source?.id);

	if (windowId) {
		try {
			const { stdout } = await execFileAsync("xwininfo", ["-id", String(windowId)], {
				timeout: 1500,
			});
			const bounds = parseXwininfoBounds(stdout);
			if (bounds && bounds.width > 0 && bounds.height > 0) {
				return bounds;
			}
		} catch {
			return null;
		}
		// Do not track a different same-title window after the selected ID disappears.
		return null;
	}

	const windowTitle =
		typeof source.windowTitle === "string" ? source.windowTitle.trim() : source.name.trim();
	if (!windowTitle) {
		return null;
	}

	try {
		const { stdout } = await execFileAsync("xwininfo", ["-name", windowTitle], {
			timeout: 1500,
		});
		const bounds = parseXwininfoBounds(stdout);
		return bounds && bounds.width > 0 && bounds.height > 0 ? bounds : null;
	} catch {
		return null;
	}
}

export function stopInteractionCapture() {
	if (interactionCaptureCleanup) {
		interactionCaptureCleanup();
		setInteractionCaptureCleanup(null);
	}
}

export function stopWindowBoundsCapture() {
	if (windowBoundsCaptureInterval) {
		clearInterval(windowBoundsCaptureInterval);
		setWindowBoundsCaptureInterval(null);
	}
	setSelectedWindowBounds(null);
}

async function refreshSelectedWindowBounds(
	captureInterval: NodeJS.Timeout,
	onBoundsReady?: () => void,
) {
	const source = selectedSource;
	if (!source?.id?.startsWith("window:")) {
		setSelectedWindowBounds(null);
		return;
	}

	let bounds: TrackedWindowBounds | null = null;

	if (process.platform === "darwin") {
		bounds = await resolveMacWindowBounds(source, { requireFresh: Boolean(onBoundsReady) });
	} else if (process.platform === "win32") {
		// The legacy title fallback cannot verify that a drawing belongs to this window.
		if (!onBoundsReady || parseWindowId(source.id)) {
			bounds = await resolveWindowsWindowBounds(source);
		}
	} else if (process.platform === "linux") {
		bounds = await resolveLinuxWindowBounds(source);
	}

	if (windowBoundsCaptureInterval === captureInterval && selectedSource?.id === source.id) {
		// Legacy Windows helpers may return partial geometry. Never publish it
		// to the active board or recover closed boards through invalid coordinates.
		if (
			bounds &&
			(!getWindowBoundsFromNativeSource(bounds) ||
				(bounds.physicalOrigin &&
					![bounds.physicalOrigin.x, bounds.physicalOrigin.y].every(Number.isFinite)))
		)
			bounds = null;
		setSelectedWindowBounds(bounds);
		if (bounds) onBoundsReady?.();
	}
}

export function startWindowBoundsCapture(onBoundsReady?: () => void) {
	stopWindowBoundsCapture();

	if (
		!["darwin", "win32", "linux"].includes(process.platform) ||
		!selectedSource?.id?.startsWith("window:") ||
		(windowsWindowCaptureSize?.sourceId === selectedSource.id &&
			windowsWindowCaptureSize.physicalOrigin)
	) {
		return;
	}

	let refreshing = false;
	const refresh = () => {
		if (refreshing) return;
		refreshing = true;
		void refreshSelectedWindowBounds(interval, onBoundsReady).finally(() => {
			refreshing = false;
		});
	};
	const interval = setInterval(refresh, 250);
	setWindowBoundsCaptureInterval(interval);
	refresh();
}
