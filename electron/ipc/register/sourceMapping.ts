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

// Chromium can return an opaque PipeWire source for both monitors and
// windows. Do not infer which display was shared from cursor position.
export async function confirmPortalDisplay(
	displayId: string | null,
	displays: ReadonlyArray<Pick<Electron.Display, "id" | "label" | "bounds">>,
	ask: (options: Electron.MessageBoxOptions) => Promise<{ response: number }>,
) {
	const available = displays.filter((display) => display.id !== -1 && display.id !== -10);
	if (!available.length) return null;
	if (displayId && available.some((display) => String(display.id) === displayId))
		return displayId;
	const { response } = await ask({
		type: "question",
		title: "Cursor tracking",
		message: "Which monitor did you share?",
		detail: "The Linux screen picker did not identify the monitor. Choose the same monitor to record pointer movement and clicks for automatic zoom. If you shared a window, skip tracking.",
		buttons: [
			"Skip tracking",
			...available.map(
				({ label, bounds }, index) =>
					`${index + 1}. ${label || "Display"} (${bounds.width} × ${bounds.height}, x ${bounds.x}, y ${bounds.y})`,
			),
		],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
	});
	const chosen = available[response - 1];
	return chosen ? String(chosen.id) : null;
}
