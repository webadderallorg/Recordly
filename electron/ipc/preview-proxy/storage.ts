import { createHash } from "node:crypto";
import { type BigIntStats, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { app, shell } from "electron";
import { withIdleSession } from "../../instanceSession";

const CACHE_NAME = /^Recordly-Previews-[a-f0-9]{64}$/i;
const CACHE_PROBE_ID = "0".repeat(64);
function canonical(root: string) {
	try {
		// Match fs.promises.realpath used by export destinations. On Windows
		// realpathSync alone can leave an 8.3 alias such as RUNNER~1 intact.
		return process.platform === "win32" ? realpathSync.native(root) : realpathSync(root);
	} catch {
		return path.resolve(root);
	}
}

function isInsideRoot(directory: string, root: string) {
	const relative = path.relative(canonical(root), directory);
	return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

function forbiddenPreviewRoots() {
	return [
		app.getPath("userData"),
		app.getPath("temp"),
		app.isPackaged
			? path.join(process.resourcesPath, "assets")
			: path.join(app.getAppPath(), "public"),
		...(process.windowsStore ? [path.join(app.getPath("videos"), "Recordly")] : []),
	];
}

function fallbackPreviewParent(roots: string[]) {
	let appData: string;
	try {
		appData = canonical(app.getPath("appData"));
	} catch {
		return null;
	}
	const probe = path.join(appData, "Recordly-Previews-" + CACHE_PROBE_ID);
	return roots.some((root) => isInsideRoot(probe, root)) ? null : appData;
}

function previewCacheParents() {
	const siblingParent = path.dirname(canonical(app.getPath("userData")));
	const parents = new Set([siblingParent]);
	const roots = forbiddenPreviewRoots();
	const siblingProbe = path.join(siblingParent, "Recordly-Previews-" + CACHE_PROBE_ID);
	if (roots.some((root) => isInsideRoot(siblingProbe, root))) {
		const fallback = fallbackPreviewParent(roots);
		if (fallback) parents.add(fallback);
	}
	return parents;
}

// Older builds allow broad reads below userData and temp. Give each
// exclusively reserved Chromium session a private sibling of the profile,
// falling back to appData when a portable copy runs from inside temp.
export function previewDirectory(sessionData: string) {
	const id = createHash("sha256").update(canonical(sessionData)).digest("hex");
	const roots = forbiddenPreviewRoots();
	const siblingParent = path.dirname(canonical(app.getPath("userData")));
	const siblingDirectory = path.join(siblingParent, "Recordly-Previews-" + id);
	if (!roots.some((root) => isInsideRoot(siblingDirectory, root))) return siblingDirectory;
	const fallback = fallbackPreviewParent(roots);
	if (fallback) return path.join(fallback, "Recordly-Previews-" + id);
	throw new Error("No isolated preview directory");
}

export function isPreviewCacheFile(file: string) {
	const directory = path.dirname(file);
	const name = path.basename(directory);
	if (CACHE_NAME.test(name)) {
		const parent = canonical(path.dirname(directory));
		if (parent === path.dirname(canonical(app.getPath("userData")))) return true;
		return previewCacheParents().has(parent);
	}
	if (name.toLowerCase() !== "preview-proxies") return false;
	const session = canonical(path.dirname(directory));
	if (session === canonical(app.getPath("sessionData"))) return true;
	const relative = path
		.relative(canonical(app.getPath("userData")), session)
		.split(path.sep)
		.join("/");
	return /^(?:session|instance-sessions\/slot-\d+)?$/i.test(relative);
}

async function entries(directory: string) {
	const stat = await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!stat?.isDirectory()) return [];
	return fs.readdir(directory);
}

// A previous build may have left previews in an unused instance slot.
export async function clearLegacySessions(current: string) {
	const profile = app.getPath("userData");
	const slots = path.join(profile, "instance-sessions");
	const primary = path.join(profile, "session");
	const sessions = new Map([
		[profile, "primary"],
		[primary, "primary"],
	]);
	for (const slot of await entries(slots)) {
		if (/^slot-\d+$/.test(slot)) sessions.set(path.join(slots, slot), slot);
	}
	const ownSlot = sessions.get(current);
	sessions.set(current, ownSlot ?? "primary");
	let pending = false;
	for (const [session, slot] of sessions) {
		try {
			const stat = await fs.lstat(session).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
			});
			if (
				!stat?.isDirectory() ||
				!(await entries(path.join(session, "preview-proxies"))).length
			)
				continue;
			if (session === current || slot === ownSlot) await clearLegacyPreviews(session);
			else if (
				!(await withIdleSession(profile, slot, session, (signal) =>
					clearLegacyPreviews(session, signal),
				))
			)
				pending = true;
		} catch {
			pending = true;
		}
	}
	if (pending) throw new Error("Legacy preview cleanup pending");
}

// Clean only Recordly generations in a reserved session.
// Never descend through links or remove other files in the legacy folder.
export async function clearLegacyPreviews(sessionData: string, signal?: AbortSignal) {
	const directory = path.join(sessionData, "preview-proxies");
	for (const name of await entries(directory)) {
		if (
			!/^(?:[a-f0-9]{64}-\d{13}\.mp4|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.part)$/.test(
				name,
			)
		)
			continue;
		const file = path.join(directory, name);
		if ((await fs.lstat(file)).isFile()) {
			signal?.throwIfAborted();
			// Legacy exports could share this naming pattern. Keep cleanup recoverable.
			await shell.trashItem(file);
		}
	}
}

// realpath cannot distinguish hard links. Only multiply linked destinations
// need an inode comparison against managed files.
export async function isLinkedPreview(target: BigIntStats) {
	if (target.nlink <= 1n) return false;
	const profile = canonical(app.getPath("userData"));
	const parents = previewCacheParents();
	const slots = path.join(profile, "instance-sessions");
	const directories = new Set([
		path.join(app.getPath("sessionData"), "preview-proxies"),
		path.join(profile, "preview-proxies"),
		path.join(profile, "session", "preview-proxies"),
		...(await entries(slots))
			.filter((name) => /^slot-\d+$/.test(name))
			.map((name) => path.join(slots, name, "preview-proxies")),
		...(
			await Promise.all(
				[...parents].map(async (parent) =>
					(
						await entries(parent)
					)
						.filter((name) => CACHE_NAME.test(name))
						.map((name) => path.join(parent, name)),
				),
			)
		).flat(),
	]);
	for (const directory of directories) {
		for (const name of await entries(directory)) {
			const stat = await fs
				.lstat(path.join(directory, name), { bigint: true })
				.catch((error: NodeJS.ErrnoException) => {
					if (error.code !== "ENOENT") throw error;
				});
			if (stat?.dev === target.dev && stat.ino === target.ino) return true;
		}
	}
	return false;
}
