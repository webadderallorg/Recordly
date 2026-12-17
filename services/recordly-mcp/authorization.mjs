import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";

import { permissionsForScope } from "./permissions.mjs";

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
	const permissions = permissionsForScope(scope);
	if (key === "doctor") return permissions.size > 0;
	if (recording.has(key)) return permissions.has("capture");
	if (key === "record_demo") return permissions.has("demo");
	if (key === "trash_project") return permissions.has("trash");
	if (key === "request_share" || key === "share_status") return permissions.has("share");
	if (key.startsWith("export_") || key === "cancel_export") return permissions.has("export");
	return permissions.has(readOnly ? "read" : "edit");
}
// Recheck the local grant after permission changes or disconnects, even for saved files.
function desktopScope(token, connecting) {
	const path = process.env.RECORDLY_EDITOR_SOCKET;
	if (!path || !token) return null;
	return new Promise((resolve) => {
		const socket = createConnection({ path });
		let reply = "";
		const finish = (scope = null) => {
			socket.destroy();
			resolve(scope);
		};
		socket.setTimeout(9000, () => finish());
		socket.on("error", () => finish());
		socket.on("connect", () =>
			socket.write(JSON.stringify({ kind: "access", token, connecting }) + "\n"),
		);
		socket.setEncoding("utf8");
		socket.on("data", (part) => {
			reply += part;
			if (reply.length > 1024) finish();
		});
		socket.on("end", () => {
			try {
				const { scope } = JSON.parse(reply);
				finish(permissionsForScope(scope).size ? scope : null);
			} catch {
				finish();
			}
		});
	});
}

export async function accessLevel({ connecting = false } = {}) {
	const dir = process.env.RECORDLY_AGENT_DIR;
	if (import.meta.requireDesktopGrant)
		return dir ? desktopScope(process.env.RECORDLY_AGENT_TOKEN, connecting) : null;
	if (!dir) return "full"; // Standalone installation scoped by the command line.
	const token = process.env.RECORDLY_AGENT_TOKEN;
	if (!token) return null;
	const grants = JSON.parse(await readFile(join(dir, "clients.json"), "utf8"));
	const hash = createHash("sha256").update(token).digest("hex");
	const grant = Object.values(grants).find((g) => g.hash === hash);
	return grant?.scopeV2 ?? grant?.scope ?? null;
}
