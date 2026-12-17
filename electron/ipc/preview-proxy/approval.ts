import path from "node:path";
import { approvedLocalReadPaths } from "../state";

// Generic recording grants are insufficient for cached derivatives. Only
// the proxy handler knows which approved original produced a generation.
const sources = new Map<string, string>();
export function isPreviewCacheFile(file: string) {
	return (
		path.basename(path.dirname(file)).toLowerCase() === "preview-proxies" &&
		/^(?:[a-f0-9]{64}-[0-9]+\.mp4|[a-f0-9-]{36}\.part)$/i.test(path.basename(file))
	);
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
