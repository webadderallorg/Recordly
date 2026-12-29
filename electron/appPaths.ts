import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import {
	hasOtherLiveInstance,
	reserveInstanceSession,
	shareSafeStorageKeyWhenReady,
} from "./instanceSession";
import { portableDataPaths, resolvePortableDataDir } from "./portableDataDir";

// Must run before Chromium starts. A later setPath still leaves an empty
// AppData folder behind and keeps cookies, cache, and crash dumps there.
// CLI renders must never share the interactive app's user data or Chromium
// session, including dev and portable builds. Only remove our own directory.
const cliRender = process.argv.includes("--render");
function configureRenderProfile() {
	const profile = mkdtempSync(path.join(app.getPath("temp"), "recordly-cli-render-"));
	const identity = lstatSync(profile);
	const cleanup = () => {
		try {
			const current = lstatSync(profile, { throwIfNoEntry: false });
			if (
				current?.isDirectory() &&
				current.dev === identity.dev &&
				current.ino === identity.ino
			)
				rmSync(profile, { recursive: true, force: true });
		} catch (error) {
			console.warn("[cli-render] Could not remove temporary profile", error);
		}
	};
	app.once("quit", cleanup);
	process.once("exit", cleanup);
	const sessionPath = path.join(profile, "session");
	mkdirSync(sessionPath);
	app.setPath("userData", profile);
	app.setPath("sessionData", sessionPath);
	process.env.RECORDLY_SMOKE_EXPORT = "1";
}

const portableDir = cliRender
	? null
	: resolvePortableDataDir({
			portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR,
			executablePath: process.execPath,
			platform: process.platform,
			packaged: app.isPackaged,
			windowsStore: process.windowsStore,
			devServer: Boolean(process.env.VITE_DEV_SERVER_URL),
		});
if (cliRender) {
	configureRenderProfile();
} else if (portableDir) {
	const portable = portableDataPaths(portableDir);
	app.setPath("userData", portable.userData);
	app.setPath("sessionData", portable.sessionData);
	// On Windows, Electron aliases "cache" to base::DIR_ROAMING_APP_DATA, which
	// also backs "appData". Override "userCache" so app.getPath("appData") keeps
	// pointing at the real roaming AppData folder.
	app.setPath("userCache", portable.cache);
	app.setPath("logs", portable.logs);
	app.setPath("crashDumps", portable.crashDumps);
} else if (process.env.VITE_DEV_SERVER_URL) {
	const devUserDataPath = path.join(app.getPath("appData"), "Recordly-dev");
	mkdirSync(path.join(devUserDataPath, "session"), { recursive: true });
	app.setPath("userData", devUserDataPath);
	app.setPath("sessionData", path.join(devUserDataPath, "session"));
}

let instanceSession: ReturnType<typeof reserveInstanceSession> | undefined;
let isPrimarySession = false;
let deferForUpdate = false;

/** True when this process owns the profile's primary Chromium storage and its secure-storage key. */
export function usesPrimaryInstanceSession(): boolean {
	return isPrimarySession;
}

export function beginMacUpdate() {
	return instanceSession?.beginUpdate() ?? false;
}

export function cancelMacUpdate() {
	instanceSession?.cancelUpdate();
}

// Reuse existing Chromium storage for the primary process and durable isolated
// slots for additional processes. Projects and account storage remain shared.
export function initializeInstanceSession() {
	// A freshly allocated CLI profile is private, with no shared key or lock to reserve.
	if (cliRender) return false;
	if (instanceSession) return deferForUpdate;
	const primarySessionPath = app.getPath("sessionData");
	const reservation = reserveInstanceSession(app.getPath("userData"), primarySessionPath);
	try {
		// A protocol-only launch may still have to relay an OAuth return.
		// Remember the conflict now, but wait for the startup queue to drain.
		deferForUpdate =
			process.platform === "darwin" &&
			app.isPackaged &&
			hasOtherLiveInstance(app.getPath("userData"), "updates");
		if (process.platform === "win32") {
			try {
				const shared = shareSafeStorageKeyWhenReady(
					primarySessionPath,
					reservation.sessionPath,
				);
				if (shared === "no-primary-key")
					console.warn(
						"[instance-session] The primary profile has no secure storage key yet; this " +
							"instance uses its own until a later launch shares it (the replaced key is kept).",
					);
			} catch (error) {
				console.warn("[instance-session] Could not share the secure storage key", error);
			}
		}
		app.setPath("sessionData", reservation.sessionPath);
	} catch (error) {
		reservation.release();
		throw error;
	}
	instanceSession = reservation;
	isPrimarySession = reservation.sessionPath === primarySessionPath;
	const release = () => reservation.release();
	if (process.platform === "darwin") app.once("quit", release);
	else app.once("will-quit", release);
	process.once("exit", release);
	return deferForUpdate;
}

export const USER_DATA_PATH = app.getPath("userData");
// Keep Store-created videos/projects outside package state, which is removed on
// uninstall. A user's saved custom recording directory still takes precedence.
export const RECORDINGS_DIR = process.windowsStore
	? path.join(app.getPath("videos"), "Recordly")
	: path.join(USER_DATA_PATH, "recordings");
