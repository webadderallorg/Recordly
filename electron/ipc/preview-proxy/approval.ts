import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import type { PreviewProxyProfile } from "../../../src/lib/preview-proxy/profile";
import { approvedLocalReadPaths } from "../state";
import { sourceKey } from "./cache";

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
	if (grant.source !== source || !matchesSourceVersion(file, grant))
		throw Error("Mismatched preview source");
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
export function replaceSessionApprovals(next: Set<string>, isCurrent: () => boolean) {
	if (!isCurrent()) return false;
	// Inspect only leased files at project handoff (at most 12). Keep the
	// version check and grant replacement in one turn so a new lease cannot
	// arrive between the two. No filesystem work on the playback hot path.
	for (const [file, grant] of sources) {
		if (next.has(grant.source) && matchesSourceVersion(file, grant)) next.add(file);
		else sources.delete(file);
	}
	approvedLocalReadPaths.clear();
	for (const file of next) approvedLocalReadPaths.add(file);
	return true;
}

function matchesSourceVersion(file: string, { source, profile }: Grant) {
	try {
		const key = sourceKey(source, profile, lstatSync(source, { bigint: true }));
		return path.basename(file).startsWith(key + "-");
	} catch {
		return false;
	}
}
export function hasMediaGrant(file: string) {
	if (!approvedLocalReadPaths.has(file)) return false;
	if (!isPreviewCacheFile(file)) return true;
	const source = sources.get(file)?.source;
	return !!source && approvedLocalReadPaths.has(source);
}
