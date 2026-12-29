import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerCaptions } from "./captions.mjs";

function tools(media) {
	const calls = new Map();
	registerCaptions({
		media,
		revision: z.literal("rev"),
		ProjectError: Error,
		tool: (key, _, schema, run) =>
			calls.set(key, (args) =>
				run(z.strictObject(schema).parse({ revision: "rev", ...args })),
			),
		send: async (request) =>
			request.edit.op === "export" ? { subtitle: "WEBVTT\n\n", count: 1 } : request,
	});
	return (key, args) => calls.get(key)(args);
}
test("defaults to non-replacement and bounds cue edits", async () => {
	const call = tools();
	assert.deepEqual(await call("transcribe", {}), {
		kind: "edit",
		revision: "rev",
		edit: { action: "captions", op: "transcribe", replaceExisting: false },
	});
	assert.equal((await call("read_captions", { limit: 0 })).edit.limit, 0);
	assert.throws(() => call("edit_captions", { settings: { maxRows: 100 } }));
	assert.throws(() => call("edit_captions", { updates: [{ id: "a", text: " " }] }));
	await assert.rejects(call("export_captions", { format: "vtt" }), /media directory/);
});
test("writes unique local subtitle files only in the connected folder", async (t) => {
	const media = await mkdtemp(join(tmpdir(), "recordly-caption-"));
	t.after(() => rm(media, { recursive: true, force: true }));
	const call = tools(media);
	const first = await call("export_captions", { format: "vtt" });
	const next = await call("export_captions", { format: "vtt" });
	assert.notEqual(first.path, next.path);
	assert.equal(dirname(first.path), media);
	assert.equal(await readFile(first.path, "utf8"), "WEBVTT\n\n");
	assert.throws(() => call("export_captions", { format: "vtt", path: "elsewhere" }));
});
test("uses agent-supplied translations and distinct read-only cut recommendations", async () => {
	const call = tools();
	const translations = [{ id: "a", text: "Olá" }];
	assert.equal(
		(await call("translate_captions", { language: "pt-BR", translations })).edit.op,
		"translate",
	);
	assert.throws(() => call("translate_captions", { language: "original", translations }));
	assert.throws(() => call("translate_captions", { language: "../../dir", translations }));
	assert.equal(
		(await call("switch_caption_track", { language: "original" })).edit.op,
		"switch_track",
	);
	assert.equal((await call("suggest_cuts", {})).edit.minGapMs, 1500);
});
