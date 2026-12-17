import assert from "node:assert/strict";
import test from "node:test";
import { allowed } from "./authorization.mjs";
import { allowsEditorRequest, permissionsForScope, scopeForPermissions } from "./permissions.mjs";

test("legacy scopes round-trip and malformed or incomplete custom grants fail closed", () => {
	for (const name of ["read", "edit", "capture", "full"])
		assert.equal(scopeForPermissions(permissionsForScope(name)), name);
	for (const invalid of [
		null,
		"unknown",
		"custom:",
		"custom:read,root",
		"custom:trash",
		"custom:read,demo",
		"custom:read,read",
		"custom:export,read",
	]) {
		assert.equal(allowed(invalid, "list_projects", true), false);
		assert.equal(allowsEditorRequest(invalid, { kind: "trash" }), false);
	}
});

test("MCP and desktop requests agree on individually granted capabilities", () => {
	const cases = [
		["edit", "edit_timeline", { kind: "edit", edit: { action: "timeline" } }],
		["export", "export_mp4", { kind: "export" }],
		["export", "cancel_export", { kind: "cancel" }],
		["export", "export_status", { kind: "status" }, true],
		["export", "export_captions", { kind: "edit", edit: { action: "captions", op: "export" } }],
		["capture", "start_native_recording", { kind: "capture" }],
		["demo", "record_demo", { kind: "demo" }],
		[
			"share",
			"request_share",
			{ kind: "edit", edit: { action: "workflow", op: "request_share" } },
		],
		[
			"share",
			"share_status",
			{ kind: "edit", edit: { action: "workflow", op: "share_status" } },
			true,
		],
		["trash", "trash_project", { kind: "trash" }],
	];
	for (const capability of ["edit", "export", "capture", "demo", "share", "trash"]) {
		const selected = new Set(["read", capability]);
		if (capability === "demo") selected.add("edit");
		const scope = scopeForPermissions(selected);
		assert.deepEqual(permissionsForScope(scope), selected);
		for (const [permission, tool, request, readOnly = false] of cases) {
			assert.equal(
				allowed(scope, tool, readOnly),
				selected.has(permission),
				scope + " " + tool,
			);
			assert.equal(
				allowsEditorRequest(scope, request),
				selected.has(permission),
				scope + " " + request.kind,
			);
		}
	}
});
