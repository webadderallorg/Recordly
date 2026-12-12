import { isLikelyLinuxWaylandSession } from "./ipc/register/sourceMapping";

export interface HudOverlayTaskbarOptions {
	skipTaskbar: boolean;
	focusable: boolean;
	type?: "panel";
}

export function getHudOverlayTaskbarOptions(platform: NodeJS.Platform): HudOverlayTaskbarOptions {
	const showInWindowsTaskbar = platform === "win32";
	return {
		skipTaskbar: !showInWindowsTaskbar,
		focusable: showInWindowsTaskbar || platform === "darwin",
		// A regular macOS window can activate the app on click even when it
		// cannot take focus, raising Home behind the HUD. Use a native
		// non-activating panel so HUD controls leave the foreground app alone.
		// Keep the panel focusable: disabling key focus routes clicks through
		// macOS app activation and focuses the normal Home window instead.
		...(platform === "darwin" ? { type: "panel" as const } : {}),
	};
}

export function supportsResizableHudOverlay(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	ozonePlatform?: string,
): boolean {
	return platform === "linux" && !supportsX11HudWindowDrag(platform, env, ozonePlatform);
}
export function supportsX11HudWindowDrag(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	ozonePlatform?: string,
): boolean {
	return (
		platform === "linux" &&
		Boolean(env.DISPLAY?.trim()) &&
		(ozonePlatform === "x11" ||
			(ozonePlatform !== "wayland" && !isLikelyLinuxWaylandSession(env)))
	);
}
