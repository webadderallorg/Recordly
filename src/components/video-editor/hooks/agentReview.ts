import type { EditorRequest } from "@/shared/editorAgent";
import type { createProjectData } from "../projectPersistence";

type Snapshot = ReturnType<typeof createProjectData>;
export function projectKey(path: string, snapshot: Snapshot) {
	// Library renames keep the ID and directory. Save As and MCP copies get new IDs.
	const normalized = path.split("\\").join("/");
	const scope = snapshot.projectId
		? normalized.slice(0, normalized.lastIndexOf("/") + 1)
		: normalized;
	return JSON.stringify([scope, snapshot.projectId ?? null]);
}
export function changesProject(edit: Extract<EditorRequest, { kind: "edit" }>["edit"]) {
	switch (edit.action) {
		case "workflow":
			return ["undo_edit", "redo_edit", "apply_preset"].includes(edit.op);
		case "panel":
		case "playback":
		case "open":
			return false;
		case "captions":
			return !["read", "suggest_cuts", "export"].includes(edit.op);
		case "batch":
			return !("dryRun" in edit && edit.dryRun);
		default:
			return true;
	}
}
export function reviewChanges(before: Snapshot, after: Snapshot) {
	const old = before.editor as Record<string, unknown>,
		next = after.editor as Record<string, unknown>;
	const fields = [...new Set([...Object.keys(old), ...Object.keys(next)])].sort();
	const changes = fields
		.filter((field) => JSON.stringify(old[field]) !== JSON.stringify(next[field]))
		.map((field) => {
			const a = old[field],
				b = next[field];
			if (Array.isArray(a) || Array.isArray(b))
				return {
					field,
					beforeCount: Array.isArray(a) ? a.length : 0,
					afterCount: Array.isArray(b) ? b.length : 0,
				};
			if (typeof a === "boolean" || typeof a === "number")
				return { field, before: a, after: typeof b === typeof a ? b : undefined };
			return { field };
		});
	return { sourceChanged: before.videoPath !== after.videoPath, changes };
}
