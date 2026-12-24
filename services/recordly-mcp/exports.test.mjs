import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerExports } from "./exports.mjs";

function tools(overrides = {}) {
	const methods = {};
	registerExports({
		tool: (key, _description, schema, run) => {
			methods[key] = (args) => run(z.object(schema).parse(args));
		},
		revision: z.string().uuid(),
		ProjectError: Error,
		...overrides,
	});
	return methods;
}
test("MP4 waits by default and registers the finished file", async () => {
	const revision = randomUUID(),
		jobId = randomUUID();
	const requests = [];
	const api = tools({
		send: async (command) => {
			requests.push(command);
			return command.kind === "export"
				? { jobId, state: "running" }
				: { jobId, state: "completed", path: "output.mp4" };
		},
		rememberExport: async (path) => {
			assert.equal(path, "output.mp4");
			return "verified";
		},
	});
	const result = await api.export_mp4({ revision, outputPath: "unexpected.mp4" });
	assert.equal(result.exportId, "verified");
	assert.deepEqual(requests, [
		{
			kind: "export",
			revision,
			format: "mp4",
			fps: 30,
			resolution: "1080p",
			quality: "balanced",
		},
		{ kind: "status", jobId },
	]);
	assert.throws(() => api.export_mp4({ revision, fps: 99 }));
});
test("GIF supports background rendering, status and cancellation by job ID", async () => {
	const revision = randomUUID(),
		jobId = randomUUID();
	const requests = [];
	const api = tools({
		send: async (command) => {
			requests.push(command);
			return { jobId, state: command.kind === "cancel" ? "cancelled" : "running" };
		},
	});
	assert.equal(
		(await api.export_gif({ revision, size: "1080p", loop: false, wait: false })).jobId,
		jobId,
	);
	assert.equal((await api.export_status({ jobId })).state, "running");
	assert.equal((await api.cancel_export({ jobId })).state, "cancelled");
	assert.deepEqual(requests, [
		{
			kind: "export",
			revision,
			format: "gif",
			fps: 15,
			size: "large",
			loop: false,
			optimize: false,
		},
		{ kind: "status", jobId },
		{ kind: "cancel", jobId },
	]);
});
test("rejects a finished file from a different job", async () => {
	const api = tools({
		send: async () => ({ jobId: randomUUID(), state: "completed", path: "wrong.mp4" }),
	});
	await assert.rejects(api.export_status({ jobId: randomUUID() }), /different export job/);
});
test("audio can target the editor mix, one imported region or one lane without a video render", async () => {
	const revision = randomUUID();
	const requests = [];
	const api = tools({
		send: async (command) => {
			requests.push(command);
			return { jobId: randomUUID(), state: "running" };
		},
	});
	for (const selection of [{}, { trackId: "region-1" }, { trackIndex: 0, format: "m4a" }]) {
		await api.export_audio({ revision, ...selection, wait: false });
		assert.deepEqual(requests.at(-1), {
			kind: "export",
			revision,
			format: "wav",
			...selection,
		});
	}
	await assert.rejects(api.export_audio({}), /revision/);
	await assert.rejects(api.export_audio({ revision, trackId: "one", trackIndex: 0 }), /either/);
	await assert.rejects(api.export_audio({ exportId: "completed", revision }), /only/);
	assert.equal(requests.length, 3);
});
test("audio exports decode to the requested format from a verified MP4 only", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-audio-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const mp4 = join(dir, "silent.mp4");
	const run = (args) =>
		execFileSync(process.env.RECORDLY_FFMPEG || "ffmpeg", ["-nostdin", "-v", "error", ...args]);
	run([
		"-f",
		"lavfi",
		"-i",
		"anullsrc=sample_rate=44100:channel_layout=mono",
		"-t",
		"0.2",
		"-c:a",
		"aac",
		mp4,
	]);
	const exports = new Map([["verified", mp4]]);
	const api = tools({
		resolveExport: async (id) => exports.get(id),
		rememberExport: async (file) => {
			const id = randomUUID();
			exports.set(id, file);
			return id;
		},
	});
	await assert.rejects(api.export_audio({ exportId: mp4 }), /completed MP4/);
	for (const format of ["wav", "m4a"]) {
		const { path, exportId } = await api.export_audio({ exportId: "verified", format });
		assert.equal(exports.get(exportId), path);
		assert.ok(path.endsWith("." + format));
		assert.ok(
			run(["-f", format === "wav" ? "wav" : "mov", "-i", path, "-f", "s16le", "-"]).length >
				0,
		);
	}
	assert.equal((await readdir(dir)).length, 3);
});
