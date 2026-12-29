import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerBatch } from "./batch.mjs";

function setup(media) {
	const sent = [];
	const tools = {};
	const revision = crypto.randomUUID();
	registerBatch({
		tool: (name, _description, schema, run) => {
			const parser = z.object(schema);
			z.toJSONSchema(parser);
			tools[name] = async (args) => run(parser.parse({ revision, ...args }));
		},
		send: async (command) => sent.push(command),
		media,
		revision: z.string().uuid(),
		ProjectError: Error,
	});
	return { tools, sent, revision };
}

test("a batch sends one command and cannot contain external or asynchronous commands", async () => {
	const { tools, sent, revision } = setup();
	for (const op of [
		"add_audio",
		"insert_video",
		"webcam",
		"open",
		"crop",
		"export",
		"request_share",
	]) {
		await assert.rejects(tools.batch_edit({ steps: [{ op, file: "abc.mp4" }] }));
	}
	assert.equal(sent.length, 0);
	const steps = [
		{ op: "duplicate", id: "a" },
		{ op: "auto_zoom" },
		{ op: "redact", startMs: 0, endMs: 500, x: 2, y: 3, width: 15, height: 10 },
	];
	await tools.batch_edit({ steps });
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0], {
		kind: "edit",
		revision,
		edit: {
			action: "batch",
			op: "apply",
			dryRun: false,
			steps: [steps[0], steps[1], { ...steps[2], color: "#000000" }],
		},
	});
});
test("retakes reject indirect files and send only the resolved approved source", async (t) => {
	const media = await realpath(await mkdtemp(join(tmpdir(), "recordly-take-")));
	t.after(() => rm(media, { recursive: true, force: true }));
	const { tools, sent } = setup(media);
	await writeFile(join(media, "video.mp4"), "fixture");
	await symlink(join(media, "video.mp4"), join(media, "link.mp4"));
	const span = { startMs: 0, endMs: 1500 };
	for (const file of ["link.mp4", "../video.mp4", "other.wav"]) {
		await assert.rejects(tools.replace_interval({ ...span, source: { file } }));
	}
	await assert.rejects(
		tools.replace_interval({ ...span, source: { file: "video.mp4", clipId: "a" } }),
	);
	await tools.replace_interval({ ...span, source: { file: "video.mp4" } });
	assert.deepEqual(sent[0].edit, {
		action: "batch",
		op: "retake",
		...span,
		mediaPath: join(media, "video.mp4"),
	});
});
