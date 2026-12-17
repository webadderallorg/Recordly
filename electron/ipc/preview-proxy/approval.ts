import { realpathSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { approvedLocalReadPaths } from "../state";

// Generic recording grants are insufficient for cached derivatives. Only
// the proxy handler knows which approved original produced a generation.
const sources = new Map<string, string>();
export function isPreviewCacheFile(file: string) {
	const directory = path.dirname(file);
	if (path.basename(directory).toLowerCase() !== "preview-proxies") return false;
	// Other instances have separate session directories under the same profile.
	// A user's own similarly named folder must keep ordinary picker semantics.
	const session = path.dirname(directory);
	const canonical = (root: string) => {
		try {
			return realpathSync(root);
		} catch {
			return path.resolve(root);
		}
	};
	const candidate = canonical(session);
	if (candidate === canonical(app.getPath("sessionData"))) return true;
	const relative = path
		.relative(canonical(app.getPath("userData")), candidate)
		.split(path.sep)
		.join("/");
	return /^(?:session|instance-sessions\/slot-\d+)?$/i.test(relative);
}
export function approveProxy(file: string, source: string) {
	if (!approvedLocalReadPaths.has(source) || isPreviewCacheFile(source))
		throw Error("Unapproved preview source");
	sources.set(file, source);
	approvedLocalReadPaths.add(file);
}
export function clearProxyApprovals() {
	sources.clear();
}
export function hasMediaGrant(file: string) {
	if (!approvedLocalReadPaths.has(file)) return false;
	if (!isPreviewCacheFile(file)) return true;
	const source = sources.get(file);
	return !!source && approvedLocalReadPaths.has(source);
}
