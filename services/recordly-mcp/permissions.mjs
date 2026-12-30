// Keep existing grant names stable for saved clients and the CLI. Custom grants
// use one canonical order so comparing two scopes also compares their access.
const permissions = ["read", "edit", "export", "capture", "demo", "share", "trash"];
const presets = new Map([
	["read", ["read"]],
	["edit", ["read", "edit", "export"]],
	["capture", ["capture"]],
	["full", permissions],
]);

export function scopeForPermissions(selected) {
	const keys = permissions.filter((key) => selected.has(key));
	if (!keys.length || keys.length !== selected.size) return null;
	if (!selected.has("read") && keys.some((key) => key !== "capture")) return null;
	if (selected.has("demo") && !selected.has("edit")) return null;
	for (const [scope, preset] of presets) {
		if (preset.length === keys.length && preset.every((key) => selected.has(key))) return scope;
	}
	return "custom:" + keys.join(",");
}

export function permissionsForScope(scope) {
	if (presets.has(scope)) return new Set(presets.get(scope));
	if (typeof scope !== "string" || !scope.startsWith("custom:")) return new Set();
	const selected = new Set(scope.slice(7).split(","));
	return scopeForPermissions(selected) === scope ? selected : new Set();
}

export function allowsEditorRequest(scope, { kind, edit }) {
	const permissions = permissionsForScope(scope);
	switch (kind) {
		case "doctor":
			return permissions.size > 0;
		case "capture":
			return permissions.has("capture");
		case "demo":
			return permissions.has("demo");
		case "trash":
			return permissions.has("trash");
		case "preview":
		case "inspect":
			return permissions.has("read");
		case "export":
		case "status":
		case "cancel":
			return permissions.has("export");
		case "open":
		case "close_background":
			return permissions.has("edit");
		case "edit":
			if (edit?.action === "workflow") {
				if (["request_share", "share_status"].includes(edit.op))
					return permissions.has("share");
				if (["list_checkpoints", "list_presets", "review_changes"].includes(edit.op))
					return permissions.has("read");
			}
			if (edit?.action === "captions") {
				if (edit.op === "export") return permissions.has("export");
				if (["read", "suggest_cuts"].includes(edit.op)) return permissions.has("read");
			}
			return permissions.has("edit");
		default:
			return false;
	}
}
