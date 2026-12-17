import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { allowed } from "./authorization.mjs";
import { registerNativeCapture } from "./captureNative.mjs";

function client(send) {
	const api = {};
	registerNativeCapture({
		send,
		ProjectError: Error,
		tool(name, _, schema, run) {
			api[name] = async (args = {}) => run(z.object(schema).parse(args));
		},
	});
	return api;
}

test("native start is silent by default and rejects invalid area/region before IPC", async () => {
	const calls = [];
	const api = client(async (args) => calls.push(args));
	const sourceId = "a".repeat(64);
	const area = { x: -100, y: 20, width: 32, height: 60 };
	await api.start_native_recording({ sourceId, area });
	assert.deepEqual(calls, [
		{
			kind: "capture",
			op: "start",
			sourceId,
			area,
			microphone: false,
			webcam: false,
			systemAudio: false,
		},
	]);
	await assert.rejects(api.start_native_recording({ sourceId, area: { ...area, width: 33 } }));
	await assert.rejects(
		api.start_native_recording({ sourceId, region: { x: 0.4, y: 0, width: 0.7, height: 0.5 } }),
	);
	assert.equal(calls.length, 1);
});

test("native controls require IDs and never issue a start or toggle", async () => {
	const calls = [];
	const api = client(async (args) => calls.push(args));
	for (const name of ["pause_recording", "resume_recording", "stop_native_recording"]) {
		await assert.rejects(api[name]());
		await api[name]({ recordingId: "take" });
	}
	assert.deepEqual(
		calls,
		["pause", "resume", "stop"].map((op) => ({ kind: "capture", op, recordingId: "take" })),
	);
});

test("manual wait ignores earlier takes and returns a newly finalized take", async () => {
	const completed = { recordingId: "new", fileName: "take.mp4" };
	const states = [{ completed: { recordingId: "old" } }, { completed, recordingId: "next" }];
	const api = client(async (args) => {
		assert.deepEqual(args, { kind: "capture", op: "status" });
		return states.shift();
	});
	assert.deepEqual(await api.wait_for_recording(), { status: "completed", ...completed });
});

test("a stalled first lookup is cancelled without stopping the take", async () => {
	const ops = [];
	const api = client(({ op }, signal) => {
		ops.push(op);
		return new Promise((resolve, reject) => {
			const late = setTimeout(() => resolve({ completed: { recordingId: "take" } }), 2500);
			signal.addEventListener(
				"abort",
				() => {
					clearTimeout(late);
					reject(signal.reason);
				},
				{ once: true },
			);
		});
	});
	assert.deepEqual(await api.wait_for_recording({ recordingId: "take", timeoutSeconds: 1 }), {
		status: "timeout",
		recordingId: "take",
	});
	assert.deepEqual(ops, ["status"]);
});
test("wait by ID requests the original receipt after a later take", async () => {
	const api = client(async ({ recordingId }) => ({
		completed: { recordingId: recordingId ?? "later", fileName: "first.mp4" },
	}));
	assert.equal((await api.wait_for_recording({ recordingId: "first" })).fileName, "first.mp4");
});
test("wait by ID resolves after stop and rejects wrong or canceled takes", async () => {
	const api = client(async () => ({ completed: { recordingId: "done", fileName: "take.mp4" } }));
	assert.equal((await api.wait_for_recording({ recordingId: "done" })).status, "completed");
	await assert.rejects(api.wait_for_recording({ recordingId: "missing" }), /unavailable/);
});

test("all native capture commands, including read-only status, require capture access", () => {
	registerNativeCapture({
		tool(key, _description, _schema, _execute, readOnly = true) {
			for (const scope of ["read", "edit", "capture", "full"]) {
				assert.equal(
					allowed(scope, key, readOnly),
					scope === "capture" || scope === "full",
					key + " " + scope,
				);
			}
		},
	});
});
