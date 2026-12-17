import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { registerCapture } from "./capture.mjs";

// This executable only writes fixture data. Never invoke native capture or TCC.
const fixture = `
const fs=require("node:fs");
const args=process.argv.slice(2),video=args.at(-1);
if(args.at(-3)==="999")process.exit(1);
if(args.includes("list")){console.log('[]');process.exit(0)}
fs.writeFileSync(video,JSON.stringify(args));
console.log(process.env.RECORDLY_CAPTURE_CLOCK==="1" && args.includes("--background") ? "ready 1797318895000" : "ready");
function finish(){
 const webcam=args.includes("--webcam"),microphone=args.includes("--microphone"),systemAudio=args.includes("--system-audio");
 if(webcam)fs.writeFileSync(video+".webcam.mov","webcam");
 fs.writeFileSync(video+".capture.json",JSON.stringify({durationMs:1024,cursorWriteFailed:args.at(-3)==="333",webcamOffsetMs:webcam?65:undefined,audioTracks:microphone||systemAudio?1:0,microphone,systemAudio}));
 console.log("1024");
 process.exit(0)
}
if(args.at(-3)==="777")setTimeout(finish,60);
process.stdin.on("end",finish).resume();
`;

async function setup(t) {
	const media = await mkdtemp(join(tmpdir(), "recordly-capture-"));
	t.after(() => rm(media, { recursive: true, force: true }));
	const helper = join(media, "fixture.cjs");
	await writeFile(helper, fixture, { mode: 0o700 });
	const projects = [];
	function connect(onCreate) {
		const handlers = new Map(),
			input = new EventEmitter();
		registerCapture({
			media,
			helper,
			launch: (file, args, options) => spawn(process.execPath, [file, ...args], options),
			listProjects: async () => projects.map((p) => p.title + ".recordly"),
			async read(name) {
				const project = projects.find((p) => p.title + ".recordly" === name);
				if (!project) throw Object.assign(Error("missing"), { code: "ENOENT" });
				return { project, revision: project.revision ?? "a".repeat(64) };
			},
			input,
			ProjectError: Error,
			title: z.string(),
			tool(name, _description, schema, handler) {
				handlers.set(name, (args) => handler(z.object(schema).parse(args)));
			},
			async create(videoPath, durationMs, title, webcam, { projectId }) {
				if (title === "taken") throw Error("title collision");
				await onCreate?.(videoPath);
				projects.push({ videoPath, durationMs, title, webcam, projectId });
				return { name: title + ".recordly", revision: "a".repeat(64) };
			},
		});
		t.after(() => input.emit("end"));
		return {
			call: async (name, args = {}) => handlers.get(name)(args),
			disconnect: () => input.emit("end"),
		};
	}
	return { media, connect, projects };
}
const start = { id: 111, pid: 222, title: "Intro" };

test("capture defaults, status, mismatched session and successful stop", async (t) => {
	const { connect, projects } = await setup(t);
	const { call } = connect();
	const session = await call("start_recording", start);
	assert.ok(z.string().uuid().safeParse(session.recordingId).success);
	assert.equal((await call("recording_status")).state, "recording");
	await assert.rejects(call("stop_recording", { recordingId: randomUUID() }), /matching/);
	await assert.rejects(call("start_recording", start), /previous/);
	const result = await call("stop_recording", { recordingId: session.recordingId });
	assert.equal(result.state, "completed");
	assert.equal(result.audioTracks, 0);
	assert.equal(projects[0].webcam, undefined);
	assert.deepEqual(JSON.parse(await readFile(result.videoPath, "utf8")), [
		"111",
		"222",
		"60",
		result.videoPath,
	]);
	assert.equal(
		(await call("recording_status", { recordingId: session.recordingId })).name,
		"Intro.recordly",
	);
	assert.equal((await call("recording_status")).recent.length, 1);
});

test("a missing cursor sidecar warns without losing the saved project", async (t) => {
	const { connect } = await setup(t);
	const { call } = connect();
	const { recordingId } = await call("start_recording", { ...start, pid: 333 });
	const result = await call("stop_recording");
	assert.equal(result.state, "completed");
	assert.match(result.cursorWarning, /cursor track/);
	const recovered = await connect().call("recover_recording", { recordingId, title: "Other" });
	assert.equal(recovered.name, result.name);
	assert.equal(recovered.cursorWarning, result.cursorWarning);
});
test("capture forwards only explicit device flags and associates the camera track", async (t) => {
	const { connect, projects } = await setup(t);
	const { call } = connect();
	await call("start_recording", {
		...start,
		background: true,
		microphone: true,
		webcam: true,
		systemAudio: true,
	});
	const result = await call("stop_recording");
	assert.deepEqual(JSON.parse(await readFile(result.videoPath, "utf8")).slice(0, 4), [
		"--background",
		"--microphone",
		"--system-audio",
		"--webcam",
	]);
	assert.equal(result.audioTracks, 1);
	assert.deepEqual(projects[0].webcam, {
		enabled: true,
		sourcePath: result.videoPath + ".webcam.mov",
		timeOffsetMs: 65,
		loop: false,
	});
});

test("disconnect finalizes the take and another client can recover a failed project save", async (t) => {
	const { connect, projects } = await setup(t);
	const client = connect();
	const { recordingId } = await client.call("start_recording", { ...start, title: "taken" });
	client.disconnect();
	for (let n = 0; n < 100; n++) {
		if ((await client.call("recording_status")).state === "recoverable") break;
		await delay(20);
	}
	const { call } = connect();
	assert.equal((await call("recording_status", { recordingId })).state, "recoverable");
	const result = await call("recover_recording", { recordingId, title: "Recovered" });
	assert.equal(result.name, "Recovered.recordly");
	assert.deepEqual(await call("recover_recording", { recordingId, title: "Duplicate" }), result);
	assert.equal(projects.length, 1);
});

test("helper failure frees the session and a time-limited take can be collected", async (t) => {
	const { connect } = await setup(t);
	const { call } = connect();
	await assert.rejects(call("start_recording", { ...start, pid: 999 }), /could not start/);
	await call("start_recording", { ...start, pid: 777 });
	for (let n = 0; n < 100; n++) {
		if ((await call("recording_status")).state === "completed") break;
		await delay(20);
	}
	assert.equal((await call("recording_status")).state, "completed");
	assert.equal((await call("stop_recording")).name, "Intro.recordly");
});

test("recovery refuses symlinks and invalid IDs", async (t) => {
	const { connect, media, projects } = await setup(t);
	const { call } = connect();
	const recordingId = randomUUID(),
		path = join(media, "recording-" + recordingId + ".mp4");
	await writeFile(
		path + ".capture.json",
		JSON.stringify({ durationMs: 1010, audioTracks: 0, microphone: false, systemAudio: false }),
	);
	try {
		await symlink(path + ".capture.json", path);
	} catch (error) {
		if (process.platform !== "win32" || error.code !== "EPERM") throw error;
		return t.skip("Creating symlinks requires Windows Developer Mode or elevation.");
	}
	await assert.rejects(call("recover_recording", { recordingId, title: "Unsafe" }));
	await assert.rejects(
		call("recover_recording", { recordingId: "../../invalid", title: "Unsafe" }),
	);
	assert.equal(projects.length, 0);
});

test("background status uses the helper clock even when startup was delayed", async (t) => {
	const { call } = (await setup(t)).connect();
	const session = await call("start_recording", { ...start, background: true });
	assert.equal(session.captureStartUnixMs, 1797318895000);
	assert.equal((await call("recording_status")).captureStartUnixMs, session.captureStartUnixMs);
	await call("stop_recording", { recordingId: session.recordingId });
});

test("different clients racing to recover a recording publish one project", async (t) => {
	const { connect, projects } = await setup(t);
	const client = connect();
	const { recordingId } = await client.call("start_recording", { ...start, title: "taken" });
	await assert.rejects(client.call("stop_recording"));
	const [a, b] = await Promise.all(
		["First", "Second"].map((title) =>
			connect(() => delay(100)).call("recover_recording", { recordingId, title }),
		),
	);
	assert.equal(projects.length, 1);
	assert.deepEqual(a, b);
});

test("receipt rename failure keeps published identity across connections", async (t) => {
	const { connect, projects } = await setup(t);
	const { call } = connect(async (video) => {
		const receipt = video + ".capture.json";
		await rename(receipt, receipt + ".old");
		await mkdir(receipt);
	});
	const { recordingId } = await call("start_recording", start);
	const saved = await call("stop_recording");
	assert.equal(saved.state, "completed");
	assert.match(saved.warning, /Receipt update failed/);
	const receipt = saved.videoPath + ".capture.json";
	await rm(receipt, { recursive: true });
	await rename(receipt + ".old", receipt);
	const recovered = await connect().call("recover_recording", { recordingId, title: "Other" });
	assert.equal(recovered.name, "Intro.recordly");
	assert.equal(projects.length, 1);
});

test("a retained receipt claim follows a renamed project but never a copy of the take", async (t) => {
	const { connect, projects } = await setup(t);
	const { call } = connect(async (video) => {
		const path = video + ".capture.json";
		await rename(path, path + ".old");
		await mkdir(path);
	});
	const { recordingId } = await call("start_recording", start);
	const saved = await call("stop_recording");
	const path = saved.videoPath + ".capture.json";
	await rm(path, { recursive: true });
	await rename(path + ".old", path);
	const original = projects[0];
	projects.unshift({ ...original, projectId: randomUUID() });
	original.title = "Renamed";
	const fresh = connect();
	const status = await fresh.call("recording_status", { recordingId });
	assert.equal(status.name, "Renamed.recordly");
	const recovered = await fresh.call("recover_recording", { recordingId, title: "Other" });
	assert.equal(recovered.name, "Renamed.recordly");
	assert.equal(projects.length, 2);
	projects.push({ ...original, title: "Duplicate" });
	await assert.rejects(
		fresh.call("recover_recording", { recordingId, title: "Other" }),
		/Multiple projects/,
	);
	assert.equal(projects.length, 3);
});

test("completed receipts resolve the latest revision after a rename and never recreate deleted projects", async (t) => {
	const { connect, projects } = await setup(t);
	const { call } = connect();
	const { recordingId } = await call("start_recording", start);
	await call("stop_recording");
	const original = projects[0];
	projects.unshift({ ...original, projectId: randomUUID() });
	original.title = "Moved";
	original.revision = "b".repeat(64);
	const fresh = connect();
	for (const status of [call, fresh.call]) {
		const result = await status("recording_status", { recordingId });
		assert.equal(result.name, "Moved.recordly");
		assert.equal(result.revision, original.revision);
	}
	const recover = () => fresh.call("recover_recording", { recordingId, title: "Other" });
	assert.equal((await recover()).name, "Moved.recordly");
	projects.pop();
	const missing = await recover();
	assert.equal(missing.state, "completed");
	assert.equal(missing.name, undefined);
	assert.match(missing.projectWarning, /already saved/);
	assert.equal(projects.length, 1);
});
