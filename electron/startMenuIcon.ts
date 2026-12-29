import { existsSync } from "node:fs";
import path from "node:path";
import { app, type ShortcutDetails, shell } from "electron";

export function startMenuIconUpdate(
	link: ShortcutDetails,
	executable: string,
	seasonalIcon: string,
	christmas: boolean,
): ShortcutDetails | undefined {
	const same = (a: string, b: string) =>
		path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
	if (!same(link.target, executable) || link.iconIndex) return;
	// Leave user-customized shortcuts alone, including after New Year.
	if (christmas) {
		if (link.icon && !same(link.icon, executable)) return;
	} else if (!link.icon || !same(link.icon, seasonalIcon)) return;
	return { ...link, icon: christmas ? seasonalIcon : executable, iconIndex: 0 };
}

export function syncStartMenuIcon(christmas: boolean) {
	if (process.platform !== "win32" || !app.isPackaged || process.windowsStore) return;
	const icon = path.win32.join(process.resourcesPath, "recordly-december.ico");
	if (christmas && !existsSync(icon)) return;
	// NSIS supports per-user and all-users installs. Never elevate for a shared shortcut.
	for (const root of [app.getPath("appData"), process.env.ProgramData]) {
		if (!root || !path.win32.isAbsolute(root)) continue;
		const shortcut = path.win32.join(
			root,
			"Microsoft",
			"Windows",
			"Start Menu",
			"Programs",
			"Recordly.lnk",
		);
		if (!existsSync(shortcut)) continue;
		try {
			const update = startMenuIconUpdate(
				shell.readShortcutLink(shortcut),
				process.execPath,
				icon,
				christmas,
			);
			if (update && !shell.writeShortcutLink(shortcut, "update", update)) {
				console.warn("Windows could not update the Recordly Start menu icon", shortcut);
			}
		} catch (error) {
			console.warn("Could not refresh the Recordly Start menu icon", shortcut, error);
		}
	}
}
