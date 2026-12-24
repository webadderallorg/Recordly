import { lstatSync } from "node:fs";
import path from "node:path";
import type { PreviewProxyProfile } from "../../../src/lib/preview-proxy/profile";
import { approvedLocalReadPaths } from "../state";
import { proxyKey, sourceKey } from "./cache";
import { isPreviewCacheFile } from "./storage";

export { isPreviewCacheFile };

// Generic recording grants are insufficient for cached derivatives. Only
// the proxy handler knows which approved original produced a generation.
type Grant = { source: string; profile: PreviewProxyProfile; readers: Set<() => void> };
const sources = new Map<string, Grant>();
export function approveProxy(
	file: string,
	source: string,
	profile: PreviewProxyProfile,
	onRevoke?: () => void,
) {
	if (!approvedLocalReadPaths.has(source) || isPreviewCacheFile(source))
		throw Error("Unapproved preview source");
	const grant = sources.get(file) ?? { source, profile, readers: new Set<() => void>() };
	if (grant.source !== source || !matchesSourceVersion(file, grant))
		throw Error("Mismatched preview source");
	sources.set(file, grant);
	const notify = () => onRevoke?.();
	grant.readers.add(notify);
	approvedLocalReadPaths.add(file);
	// Clearing a project invalidates its grants. An old release must never
	// revoke a new reader of the same cached file after reopening.
	return () => {
		grant.readers.delete(notify);
		if (sources.get(file) !== grant || grant.readers.size) return;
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
		else {
			sources.delete(file);
			for (const notify of grant.readers) notify();
		}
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
// Revalidate at HTTP range boundaries, including before the source
// change notification arrives. Ordinary media requires no extra I/O.
export async function canServeMedia(file: string) {
	if (!hasMediaGrant(file)) return false;
	const grant = sources.get(file);
	if (!grant) return true;
	const key = await proxyKey(grant.source, grant.profile).catch(() => null);
	return (
		!!key &&
		path.basename(file).startsWith(key + "-") &&
		sources.get(file) === grant &&
		hasMediaGrant(file)
	);
}

export function hasMediaGrant(file: string) {
	if (!approvedLocalReadPaths.has(file)) return false;
	if (!isPreviewCacheFile(file)) return true;
	const source = sources.get(file)?.source;
	return !!source && approvedLocalReadPaths.has(source);
}
