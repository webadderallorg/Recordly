import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerInspection, registerPreview } from "./inspection.mjs";

const ffmpeg = process.env.RECORDLY_FFMPEG || "ffmpeg";
function run(args, input) {
	return execFileSync(ffmpeg, ["-nostdin", "-loglevel", "error", ...args], {
		input,
		maxBuffer: 4 * 1024 * 1024,
	});
}
function decodedLength(block) {
	assert.equal(block.type, "image");
	assert.equal(block.mimeType, "image/jpeg");
	return run(
		["-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
		Buffer.from(block.data, "base64"),
	).length;
}
test("inspection tools decode scoped media and authorized exports", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-inspection-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const media = join(dir, "media");
	await mkdir(media);
	const source = { file: "Demo 1.mp4" };
	const after = { exportId: "completed" };
	const output = join(dir, "render.mp4");
	run([
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=320x180:rate=20:duration=3",
		"-f",
		"lavfi",
		"-i",
		"anoisesrc=sample_rate=48000:amplitude=0.15:duration=2:seed=8,adelay=1000",
		"-c:v",
		"libx264",
		"-c:a",
		"aac",
		join(media, source.file),
	]);
	run(["-f", "lavfi", "-i", "color=c=black:s=320x180:r=20:d=3", "-c:v", "libx264", output]);
	const commands = new Map();
	registerInspection({
		media,
		ProjectError: Error,
		resolveExport: async (id) => (id === after.exportId ? output : null),
		tool: (name, _, schema, invoke) =>
			commands.set(name, async (args) => invoke(z.object(schema).parse(args))),
	});
	const call = (name, args) => commands.get(name)(args);

	await t.test("anamorphic video uses display dimensions in frames and comparisons", async () => {
		const file = "anamorphic.mp4";
		run([
			"-f",
			"lavfi",
			"-i",
			"color=c=white:s=320x180:r=20:d=1",
			"-vf",
			"setsar=2",
			"-c:v",
			"libx264",
			join(media, file),
		]);
		const { content } = await call("get_frames", { source: { file }, timesMs: [0] });
		assert.equal(decodedLength(content[1]), 640 * 180 * 3);
		const pair = await call("compare_edits", { before: { file }, after, timesMs: [0] });
		assert.ok(Math.abs(JSON.parse(pair.content[0].text).changedPercent[0] - 50) < 1);
	});
	await t.test("a second rotated stream does not affect the first video crop", async () => {
		const file = "multi.mp4";
		run([
			"-i",
			output,
			"-display_rotation:v:0",
			"90",
			"-i",
			output,
			"-map",
			"0:v",
			"-map",
			"1:v",
			"-c",
			"copy",
			join(media, file),
		]);
		const { content } = await call("get_frames", {
			source: { file },
			timesMs: [0],
			region: { x: 200, y: 0, width: 100, height: 100 },
		});
		assert.equal(decodedLength(content[1]), 100 * 100 * 3);
	});

	await t.test("frame selection, cropping and labeled contact sheets", async () => {
		const { content } = await call("get_frames", {
			source,
			timesMs: [0, 1500, 2999],
			region: { x: 5, y: 10, width: 64, height: 42 },
		});
		assert.equal(content.length, 4);
		assert.equal(JSON.parse(content[0].text).durationMs, 3000);
		assert.equal(decodedLength(content[1]), 64 * 42 * 3);
		assert.notEqual(content[1].data, content[2].data);
		const sheet = await call("get_contact_sheet", {
			source,
			startMs: 100,
			endMs: 2100,
			columns: 2,
			count: 4,
		});
		assert.deepEqual(JSON.parse(sheet.content[0].text).timesMs, [350, 850, 1350, 1850]);
		assert.equal(decodedLength(sheet.content[1]), 768 * 468 * 3);
	});

	await t.test(
		"before/after results compare rendered pixels and allow shifted cuts",
		async () => {
			const pair = await call("compare_edits", {
				before: source,
				after,
				timesMs: [120],
				afterTimesMs: [700],
			});
			assert.ok(JSON.parse(pair.content[0].text).changedPercent[0] > 75);
			assert.equal(decodedLength(pair.content[1]), 1024 * 306 * 3);
			const same = await call("compare_edits", {
				before: source,
				after: source,
				timesMs: [300],
			});
			assert.deepEqual(JSON.parse(same.content[0].text).changedPercent, [0]);
		},
	);
	await t.test(
		"audio measurements distinguish a missing audio stream from quiet intervals",
		async () => {
			const report = await call("inspect_audio", { source });
			assert.equal(report.hasAudio, true);
			assert.ok(
				Number.isFinite(report.integratedLufs) && Number.isFinite(report.truePeakDbtp),
			);
			assert.equal(report.silenceCount, 1);
			assert.ok(Math.abs(report.silence[0].endMs - 1000) < 30);
			assert.deepEqual(await call("inspect_audio", { source: after }), { hasAudio: false });
		},
	);

	await t.test("automatic verification flags black, frozen and unexpected output", async () => {
		const clean = await call("check_video", {
			source,
			expectedWidth: 320,
			expectedHeight: 180,
			expectedFps: 20,
			expectedDurationMs: 3000,
			expectAudio: true,
		});
		assert.equal(clean.needsReview, false);
		assert.equal(clean.decodedFrames, 60);
		const bad = await call("check_video", {
			source: after,
			expectedWidth: 640,
			expectedFps: 30,
			expectAudio: true,
		});
		assert.equal(bad.needsReview, true);
		assert.deepEqual(bad.mismatches, ["width", "fps", "audio"]);
		assert.ok(bad.black[0].endMs > 2800);
		assert.equal(bad.still[0].startMs, 0);
	});

	await t.test("reject invalid media, paths and out-of-bounds requests", async () => {
		await writeFile(join(media, "invalid.mp4"), "#EXTM3U\n../render.mp4");
		for (const ref of [
			{ file: "invalid.mp4" },
			{ file: "../render.mp4" },
			{ file: output },
			{ file: "..\\render.mp4" },
			{ exportId: "unknown" },
			{ ...source, ...after },
		]) {
			await assert.rejects(call("get_frames", { source: ref, timesMs: [0] }));
		}
		if (process.platform !== "win32") {
			await symlink(output, join(media, "link.mp4"));
			await assert.rejects(
				call("inspect_audio", { source: { file: "link.mp4" } }),
				/regular/,
			);
		}
		await assert.rejects(call("get_frames", { source, timesMs: [3010] }), /outside/);
		await assert.rejects(
			call("get_frames", {
				source,
				timesMs: [500],
				region: { x: 300, y: 10, width: 60, height: 30 },
			}),
			/Crop/,
		);
		await assert.rejects(
			call("get_contact_sheet", { source, startMs: 1000, endMs: 20 }),
			/interval/,
		);
	});
});

test("preview requests use bounded timeline samples and connection-local before/after images", async () => {
	const before = "c87526fc-f291-4b98-b82a-34dd1299f861",
		revision = "bf9e7a44-ff58-4777-8d7b-b418b090af2f";
	function client() {
		const commands = new Map();
		registerPreview({
			ProjectError: Error,
			tool: (key, _description, schema, run) =>
				commands.set(key, async (args) => run(z.object(schema).parse(args))),
			send: async (request) => {
				assert.equal(request.kind, "preview");
				return {
					images: (request.timesMs ?? [request.mode]).map(
						(t) => "/9j/" + request.revision + t,
					),
					count: request.count,
				};
			},
		});
		return (name, args) => commands.get(name)(args);
	}
	const call = client();
	await assert.rejects(call("preview_frames", { revision, timesMs: [200, 100] }));
	await assert.rejects(call("review_edits", { revision, count: 20 }));
	await call("preview_frames", { revision: before, timesMs: [100, 500] });
	const args = { revision, baselineRevision: before };
	await assert.rejects(client()("compare_preview", args), /baseline/);
	for (const name of ["preview_contact_sheet", "review_edits"]) {
		const { content } = await call(name, { revision });
		assert.equal(content[1].mimeType, "image/jpeg");
		assert.equal(JSON.parse(content[0].text).count, 6);
	}
	const { content } = await call("compare_preview", args);
	assert.deepEqual(
		content.slice(1).map((c) => c.data),
		[100, 500].flatMap((t) => ["/9j/" + before + t, "/9j/" + revision + t]),
	);
});
