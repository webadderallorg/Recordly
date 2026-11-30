import { readWindowsWindowGeometry } from "./windowsWindowGeometry";

// Overlays (GPU vendor overlays, PowerToys, call "you're sharing" banners) keep
// click-through, always-on-top windows that Windows still reports as capturable.
// They showed up as blank source-list entries and, sitting in front of every app,
// won every click-to-pick hit test. Users had to turn the overlay off to pick a window.

// Backstop for when the native helper cannot run (blocked by antivirus, timed out):
// NVIDIA's overlay is the common case and covers the whole screen.
const KNOWN_OVERLAY_WINDOW_TITLES = [
	// NVIDIA GeForce Experience and the NVIDIA app ("NVIDIA Share.exe" / "NVIDIA Overlay.exe").
	/^nvidia geforce overlay(?: dt)?$/,
	/^nvidia overlay$/,
];

export function isKnownOverlayWindowName(name: string | undefined | null): boolean {
	const normalized = name?.trim().replace(/\s+/g, " ").toLowerCase();
	return (
		Boolean(normalized) && KNOWN_OVERLAY_WINDOW_TITLES.some((title) => title.test(normalized!))
	);
}

/**
 * Window handles that clicks pass straight through (WS_EX_TRANSPARENT). Fails open
 * with an empty set so a helper problem never hides real windows.
 */
export async function listWindowsClickThroughWindowIds(): Promise<Set<number>> {
	try {
		const ids = await readWindowsWindowGeometry(["--list-click-through-windows"]);
		return new Set(
			Array.isArray(ids)
				? ids.filter((id): id is number => typeof id === "number" && id > 0)
				: [],
		);
	} catch {
		return new Set();
	}
}
