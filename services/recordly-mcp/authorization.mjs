import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const recording = new Set([
	"list_capture_sources",
	"start_native_recording",
	"native_recording_status",
	"pause_recording",
	"resume_recording",
	"stop_native_recording",
	"wait_for_recording",
	"list_windows",
	"start_recording",
	"stop_recording",
	"recording_status",
	"recover_recording",
]);
export function allowed(scope, key, readOnly) {
	if (key === "doctor") return Boolean(scope);
	if (recording.has(key)) return scope === "full" || scope === "capture";
	if (scope === "capture" || (scope === "read" && key === "export_status")) return false;
	if (["record_demo", "trash_project", "request_share", "share_status"].includes(key))
		return scope === "full";
	return scope === "full" || scope === "edit" || (scope === "read" && readOnly);
}
export async function accessLevel() {
	const dir = process.env.RECORDLY_AGENT_DIR;
	if (!dir) return "full"; // Standalone installation scoped by the command line.
	const token = process.env.RECORDLY_AGENT_TOKEN;
	if (!token) return null;
	const grants = JSON.parse(await readFile(join(dir, "clients.json"), "utf8"));
	const hash = createHash("sha256").update(token).digest("hex");
	return Object.values(grants).find((g) => g.hash === hash)?.scope ?? null;
}
