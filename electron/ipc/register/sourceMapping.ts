export const LINUX_PORTAL_SCREEN_SOURCE_ID = "screen:linux-portal";

export function isLikelyLinuxWaylandSession(env: NodeJS.ProcessEnv) {
	const sessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase();
	if (sessionType === "wayland") {
		return true;
	}
	if (sessionType === "x11") {
		return false;
	}

	return Boolean(env.WAYLAND_DISPLAY);
}

export function getScreenSourceIdForDisplay({
	displayId,
	env = process.env,
	matchedSourceId,
	platform,
}: {
	displayId: string;
	env?: NodeJS.ProcessEnv;
	matchedSourceId?: string | null;
	platform: NodeJS.Platform | string;
}) {
	if (matchedSourceId) {
		return matchedSourceId;
	}

	if (platform === "linux" && isLikelyLinuxWaylandSession(env)) {
		return LINUX_PORTAL_SCREEN_SOURCE_ID;
	}

	return `screen:fallback:${displayId}`;
}

export async function resolveDisplayMediaSource({
	platform,
	env,
	selectedSourceId,
	getSources,
	onPortalDisplay,
}: {
	platform: string;
	env: NodeJS.ProcessEnv;
	selectedSourceId: string | null | undefined;
	getSources: () => Promise<Array<{ id: string; name: string; display_id?: string }>>;
	onPortalDisplay?: (id: string | null) => void;
}): Promise<{ id: string; name: string } | null> {
	const usePortal = platform === "linux" && isLikelyLinuxWaylandSession(env);
	if (!usePortal && (!selectedSourceId || selectedSourceId === LINUX_PORTAL_SCREEN_SOURCE_ID)) {
		return null;
	}
	if (usePortal) onPortalDisplay?.(null);
	const sources = await getSources();
	// Chromium marks sources chosen through a native picker session with :s.
	const source = usePortal
		? sources.find((source) => source.id.endsWith(":s"))
		: sources.find((source) => source.id === selectedSourceId);
	if (usePortal && source?.display_id?.trim()) onPortalDisplay?.(source.display_id.trim());
	// A vanished source must never silently become a different window or the whole screen.
	return source ? { id: source.id, name: source.name } : null;
}

/**
 * Electron reports every portal stream as a window, so identify a monitor share
 * by its first frame: it is exactly one display's size in physical pixels.
 * A window that size covers that display, so treating it as one is harmless.
 */
export function findPortalDisplayForFrame(
	frame: unknown,
	displays: ReadonlyArray<{
		id: number;
		bounds: { width: number; height: number };
		scaleFactor: number;
	}>,
): string | null {
	const { width, height } = (frame ?? {}) as { width?: unknown; height?: unknown };
	if (
		typeof width !== "number" ||
		typeof height !== "number" ||
		!Number.isInteger(width) ||
		!Number.isInteger(height) ||
		width <= 0 ||
		height <= 0
	)
		return null;
	const matches = displays.filter((display) => {
		const w = Math.round(display.bounds.width * display.scaleFactor);
		const h = Math.round(display.bounds.height * display.scaleFactor);
		return (w === width && h === height) || (w === height && h === width);
	});
	return matches.length === 1 ? String(matches[0].id) : null;
}
