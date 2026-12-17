import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerTimeline } from "./timeline.mjs";

async function setup(t, onEdit = (command) => command) {
	const media = await realpath(await mkdtemp(join(tmpdir(), "recordly-media-")));
	t.after(() => rm(media, { recursive: true, force: true }));
	const revision = crypto.randomUUID();
	const tools = {};
	registerTimeline({
		media,
		revision: z.string().uuid(),
		ProjectError: Error,
		tool: (key, _description, schema, run) => {
			tools[key] = async (edit) => run(z.object(schema).parse({ edit, revision }));
		},
		send: async (c) =>
			c.kind === "inspect" ? { revision, ready: true, clips: [{ endMs: 2000 }] } : onEdit(c),
	});
	return { media, tools, revision };
}

test("video imports restrict files to regular media children and forward revision", async (t) => {
	const { tools, media, revision } = await setup(t);
	await writeFile(join(media, "intro.mp4"), "fixture");
	const invalid = ["../intro.mp4", "/intro.mp4", "intro.wav"];
	try {
		await symlink(join(media, "intro.mp4"), join(media, "link.mp4"));
		invalid.push("link.mp4");
	} catch (error) {
		if (process.platform !== "win32" || error.code !== "EPERM") throw error;
		t.diagnostic("Windows file symlinks unavailable. Skipping the symlink assertion.");
	}
	for (const file of invalid)
		await assert.rejects(tools.edit_clips({ op: "insert_video", file }));
	assert.deepEqual(await tools.edit_clips({ op: "insert_video", file: "intro.mp4", index: 0 }), {
		kind: "edit",
		revision,
		edit: {
			action: "timeline",
			op: "insert_video",
			mediaPath: join(media, "intro.mp4"),
			index: 0,
		},
	});
});

test("partial updates do not reset unspecified settings", async (t) => {
	const { tools } = await setup(t);
	assert.deepEqual((await tools.edit_zoom({ op: "edit_zoom", id: "z", endMs: 1500 })).edit, {
		action: "timeline",
		op: "edit_zoom",
		id: "z",
		endMs: 1500,
	});
	assert.deepEqual((await tools.edit_audio({ op: "edit_audio", id: "a", volume: 0 })).edit, {
		action: "timeline",
		op: "edit_audio",
		id: "a",
		volume: 0,
	});
	await assert.rejects(tools.edit_audio({ op: "edit_audio", id: "a" }));
	await assert.rejects(
		tools.edit_zoom({
			op: "add_zoom",
			depth: 3,
			focus: { cx: 0.5, cy: 0.5 },
			startMs: 0,
			endMs: 1500,
			effect: "ring",
		}),
	);
});

test("fade import uses an independent clip and resets the source offset", async (t) => {
	let failure;
	const { tools, media } = await setup(t, (command) => {
		if (failure) throw failure;
		return command;
	});
	const bin = process.env.RECORDLY_FFMPEG || "ffmpeg";
	try {
		execFileSync(bin, ["-version"]);
	} catch {
		return t.skip("FFmpeg unavailable");
	}
	const path = join(media, "silence.wav");
	execFileSync(bin, [
		"-hide_banner",
		"-loglevel",
		"error",
		"-f",
		"lavfi",
		"-i",
		"anullsrc=r=48000:cl=stereo",
		"-t",
		"1",
		path,
	]);
	const original = await readFile(path);
	const params = {
		op: "add_audio",
		file: "silence.wav",
		startMs: 200,
		endMs: 700,
		sourceStartMs: 300,
		fadeInMs: 100,
		fadeOutMs: 100,
	};
	await assert.rejects(tools.edit_audio({ ...params, fadeInMs: 500 }));
	await assert.rejects(tools.edit_audio({ ...params, endMs: 1600 }));
	assert.deepEqual(await readdir(media), ["silence.wav"]);
	failure = Object.assign(Error("stale"), { editorRejected: true });
	await assert.rejects(tools.edit_audio(params), /stale/);
	assert.deepEqual(await readdir(media), ["silence.wav"]);
	failure = Error("disconnected");
	await assert.rejects(tools.edit_audio(params), /disconnected/);
	assert.equal((await readdir(media)).length, 2);
	failure = undefined;
	const { edit } = await tools.edit_audio(params);
	assert.notEqual(edit.mediaPath, path);
	assert.equal(edit.sourceStartMs, 0);
	assert.ok((await readFile(edit.mediaPath)).length >= 96000);
	assert.deepEqual(await readFile(path), original);
});
