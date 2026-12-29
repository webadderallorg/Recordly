import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { type BrowserWindow, screen, systemPreferences } from "electron";
import type { Rect } from "../src/components/launch/skydive/flight";
import { ensureDockIconBinary } from "./ipc/paths/binaries";

const run = promisify(execFile);
/** The launcher waits for this, so it has to lose to a slow Dock. */
const TIMEOUT_MS = 250;

async function readDockIcon(): Promise<Rect | null> {
	// Never prompts: without Accessibility the launcher uses its own starting point.
	if (process.platform !== "darwin" || !systemPreferences.isTrustedAccessibilityClient(false))
		return null;
	const bundle = path.resolve(process.execPath, "../../..");
	const { stdout } = await run(await ensureDockIconBinary(), [bundle], { timeout: 1000 });
	return parseDockIcon(stdout);
}

export function parseDockIcon(output: string): Rect | null {
	const { x, y, width, height } = JSON.parse(output);
	if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
	return { left: x, top: y, width, height };
}

/** Recordly's Dock icon in the window's own coordinates, when it is on the same display. */
export async function getDockIconInWindow(win: BrowserWindow): Promise<Rect | null> {
	let timer: NodeJS.Timeout | undefined;
	const icon = await Promise.race([
		readDockIcon().catch(() => null),
		new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), TIMEOUT_MS);
		}),
	]);
	clearTimeout(timer);
	if (!icon || win.isDestroyed()) return null;
	const bounds = win.getContentBounds();
	const center = {
		x: Math.round(icon.left + icon.width / 2),
		y: Math.round(icon.top + icon.height / 2),
	};
	if (screen.getDisplayNearestPoint(center).id !== screen.getDisplayMatching(bounds).id)
		return null;
	return { ...icon, left: icon.left - bounds.x, top: icon.top - bounds.y };
}
