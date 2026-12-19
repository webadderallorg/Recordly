import { errorResponse } from "./http.js";

const LOCK_WAIT_MS = 3000;

// Serialize owner moderation for a recording across Worker isolates. A crash
// leaves a lock rather than admitting a second writer. See the README maintenance
// procedure: lock age alone is never proof that the previous action has ended.
export async function withRecordingLock(env, code, action) {
	const token = crypto.randomUUID();
	// A disconnected request releases its lock moments after the client retries.
	// Wait briefly for that release; never steal a lock that is still held.
	const deadline = Date.now() + LOCK_WAIT_MS;
	let result;
	for (;;) {
		result = await env.DB.prepare(
			"INSERT OR IGNORE INTO recording_locks (share_code, token) VALUES (?, ?)",
		)
			.bind(code, token)
			.run();
		if (result.meta.changes || Date.now() >= deadline) break;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	if (!result.meta.changes) return errorResponse("Recording is busy. Try again shortly.", 409);
	try {
		return await action();
	} finally {
		await env.DB.prepare("DELETE FROM recording_locks WHERE share_code = ? AND token = ?")
			.bind(code, token)
			.run();
	}
}
