import { realpathSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { PreviewProxyProfile } from "../../../src/lib/preview-proxy/profile";
import { approvedLocalReadPaths } from "../state";
import { proxyKey } from "./cache";

// Generic recording grants are insufficient for cached derivatives. Only
// the proxy handler knows which approved original produced a generation.
type Grant = { source: string; profile: PreviewProxyProfile; readers: number };
const sources = new Map<string, Grant>();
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
export function approveProxy(file: string, source: string, profile: PreviewProxyProfile) {
	if (!approvedLocalReadPaths.has(source) || isPreviewCacheFile(source))
		throw Error("Unapproved preview source");
	const grant = sources.get(file) ?? { source, profile, readers: 0 };
	if (grant.source !== source) throw Error("Mismatched preview source");
	sources.set(file, grant);
	grant.readers++;
	approvedLocalReadPaths.add(file);
	// Clearing a project invalidates its grants. An old release must never
	// revoke a new reader of the same cached file after reopening.
	return () => {
		if (sources.get(file) !== grant || --grant.readers > 0) return;
		sources.delete(file);
		approvedLocalReadPaths.delete(file);
	};
}
// Reopening the same project retains the renderer’s decoder. Keep only live
// leases whose source version is still approved by the incoming project.
export async function replaceSessionApprovals(next: Set<string>, isCurrent: () => boolean) {
	const valid = new Set<Grant>();
	await Promise.all(
		Array.from(sources, async ([file, grant]) => {
			if (!next.has(grant.source)) return;
			const key = await proxyKey(grant.source, grant.profile).catch(() => null);
			if (key && path.basename(file).startsWith(key + "-")) valid.add(grant);
		}),
	);
	if (!isCurrent()) return false;
	for (const [file, grant] of sources) {
		if (valid.has(grant)) next.add(file);
		else sources.delete(file);
	}
	approvedLocalReadPaths.clear();
	for (const file of next) approvedLocalReadPaths.add(file);
	return true;
}
export function hasMediaGrant(file: string) {
	if (!approvedLocalReadPaths.has(file)) return false;
	if (!isPreviewCacheFile(file)) return true;
	const source = sources.get(file)?.source;
	return !!source && approvedLocalReadPaths.has(source);
}
