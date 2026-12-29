import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { isWindowsProjectTitle } from "./localFile.mjs";

test("Windows project titles exclude reserved device names and filename characters", () => {
	for (const title of [
		"Quarter?1",
		"A*B",
		"NUL",
		"con.2026",
		"LPT¹",
		"com1 .part",
		"a|b",
		"x:y",
		"a/b",
		"a\\b",
	])
		assert.equal(isWindowsProjectTitle(title), false, title);
	for (const title of ["Quarter 1", "COM10", "Console"])
		assert.equal(isWindowsProjectTitle(title), true, title);
});

test("MCP edits only a new copy of the inspected saved revision", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-mcp-"));
	const client = new Client({ name: "test", version: "1" });
	t.after(async () => {
		await client.close();
		await rm(dir, { recursive: true, force: true });
	});
	const name = "Original.recordly";
	const original = JSON.stringify({
		projectId: "old",
		version: 2,
		history: {},
		videoPath: "private.mp4",
		editor: {
			clipRegions: [{ id: "c", startMs: 0, endMs: 4000 }],
			autoCaptions: [{ id: "a", text: "private caption", words: [{ text: "private" }] }],
			other: 123,
		},
	});
	await writeFile(join(dir, name), original);
	const invalidNames = ["../Original.recordly"];
	try {
		await symlink(join(dir, name), join(dir, "link.recordly"));
		invalidNames.push("link.recordly");
	} catch (error) {
		if (process.platform !== "win32" || error.code !== "EPERM") throw error;
		t.diagnostic("Windows file symlinks unavailable. Skipping the symlink assertion.");
	}
	const initialFiles = await readdir(dir);
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [join(import.meta.dirname, "server.mjs"), dir, dir],
		}),
	);
	const call = (name, args) => client.callTool({ name, arguments: args });
	const data = async (name, args) => {
		const r = await call(name, args);
		assert.ok(!r.isError, r.content[0].text);
		return JSON.parse(r.content[0].text);
	};
	assert.deepEqual(await data("list_projects", {}), [name]);
	for (const n of invalidNames) assert.ok((await call("inspect_project", { name: n })).isError);
	const info = await data("inspect_project", { name });
	assert.ok(!JSON.stringify(info).includes("private"));

	const { tools } = await client.listTools();
	// Unicode property escapes cannot be compiled by several JSON Schema clients.
	for (const tool of tools) assert.ok(!JSON.stringify(tool.inputSchema).includes("p{Cc}"));
	assert.ok(
		(
			await call("save_edited_copy", {
				name,
				revision: info.revision,
				title: "bad\u0080name",
				changes: { padding: 10 },
			})
		).isError,
	);
	assert.equal(
		tools.some((t) =>
			[
				"trash_project",
				"open_project",
				"get_editor_state",
				"control_editor",
				"export_mp4",
			].includes(t.name),
		),
		false,
	);
	assert.ok(tools.some((t) => t.name === "doctor"));
	const changes = {
		background: "#112233",
		aspectRatio: "9:16",
		padding: 0,
		showCursor: false,
		cursorClickEffect: "water-ripple",
		captions: [{ id: "a", text: "Corrected" }],
		replaceZooms: [{ startMs: 500, endMs: 1500, depth: 2, cx: 0.4, cy: 0.6 }],
	};
	const args = { name, revision: info.revision, changes };
	await data("preview_edits", args);
	const save = { ...args, title: "Edited" };
	for (const patch of [
		{ title: "../escape" },
		{ title: "/bad" },
		{ changes: { videoPath: "bad" } },
		{ changes: { replaceZooms: [...changes.replaceZooms, ...changes.replaceZooms] } },
		{ changes: { captions: [{ id: "missing", text: "No" }] } },
		{ revision: "0".repeat(64) },
	]) {
		assert.ok((await call("save_edited_copy", { ...save, ...patch })).isError);
	}
	assert.deepEqual(await readdir(dir), initialFiles);
	const result = await data("save_edited_copy", save);
	assert.ok((await call("save_edited_copy", save)).isError);
	assert.equal(await readFile(join(dir, name), "utf8"), original);
	const p = JSON.parse(await readFile(join(dir, result.name), "utf8"));
	assert.notEqual(p.projectId, "old");
	assert.equal(p.videoPath, "private.mp4");
	assert.equal(p.history, undefined);
	assert.equal(p.editor.other, 123);
	assert.equal(p.editor.padding.left, 0);
	assert.equal(p.editor.wallpaper, "#112233");
	assert.equal(p.editor.showCursor, false);
	assert.equal(p.editor.cursorClickEffect, "water-ripple");
	assert.equal(p.editor.zoomRegions[0].focus.cx, 0.4);
	assert.equal(p.editor.autoCaptions[0].words, undefined);
	assert.equal(
		(await data("inspect_project", { name: result.name, includeCaptions: true })).captions[0]
			.text,
		"Corrected",
	);

	const multilingual = "Translated.recordly";
	p.version = "3";
	p.editor.autoCaptions[0].alternates = [{ language: "fr", text: "Salut" }];
	await writeFile(join(dir, multilingual), JSON.stringify(p));
	const extended = await data("inspect_project", { name: multilingual });
	const updated = await data("save_edited_copy", {
		name: multilingual,
		revision: extended.revision,
		title: "Translated copy",
		changes: { padding: 4 },
	});
	const copyData = JSON.parse(await readFile(join(dir, updated.name), "utf8"));
	assert.equal(copyData.version, "3");
	assert.deepEqual(
		copyData.editor.autoCaptions[0].alternates,
		p.editor.autoCaptions[0].alternates,
	);
	await writeFile(join(dir, "source.mp4"), "test source");
	await writeFile(
		join(dir, "logo.png"),
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
			"base64",
		),
	);
	const marker = join(
		dir,
		`.recordly-trash-${process.pid}-a24e2910-4dc8-417a-947b-c4e8ef7813d2.tmp`,
	);
	await writeFile(marker, "");
	assert.ok(
		(await call("import_video", { title: "Demo", file: "source.mp4", durationMs: 4000 }))
			.isError,
	);
	await rm(marker);
	const imported = await data("import_video", {
		title: "Demo",
		file: "source.mp4",
		durationMs: 4000,
	});
	const defaults = JSON.parse(await readFile(join(dir, imported.name), "utf8")).editor;
	assert.equal(defaults.cursorClickEffect, "none");
	assert.equal(defaults.cursorClickBounce, 0);
	assert.doesNotMatch(client.getInstructions(), /begin_review|edit_timeline/);
	const area = { x: 50, y: 40, width: 30, height: 12, startMs: 100, endMs: 2000 };
	const overlay = await data("save_edited_copy", {
		...imported,
		title: "Graphics",
		changes: {
			cursorSmoothing: 1.4,
			addOverlays: [
				{ ...area, type: "text", text: "Hello" },
				{ ...area, type: "image", file: "logo.png" },
			],
		},
	});
	const info2 = await data("inspect_project", { name: overlay.name });
	assert.equal(info2.cursorSmoothing, 1.4);
	assert.deepEqual(
		info2.overlays.map((o) => o.type),
		["text", "image"],
	);
	const points = [
		{ timeMs: 0, cx: 0.1, cy: 0.3 },
		{ timeMs: 1500, cx: 0.8, cy: 0.5, click: true },
	];
	const track = { ...overlay, title: "Pointer", targets: points };
	assert.ok(
		(await call("set_pointer_track", { ...track, targets: points.toReversed() })).isError,
	);
	const copy = await data("set_pointer_track", track);
	assert.equal(copy.estimatedReleases, 1);
	const saved = JSON.parse(await readFile(join(dir, copy.name), "utf8"));
	assert.equal(saved.editor.cursorSmoothing, 0);
	const video = saved.videoPath;
	assert.notEqual(video, join(dir, "source.mp4"));
	const samples = JSON.parse(await readFile(video + ".cursor.json", "utf8"));
	assert.ok(samples.length > 15);
	assert.ok(samples.every((s, i) => i === 0 || s.timeMs > samples[i - 1].timeMs));
	assert.equal(samples.at(-2).timeMs, 1500);
	assert.equal(samples.at(-2).interactionType, "click");
	assert.equal(samples.at(-1).interactionType, "mouseup");
	const drag = { timeMs: 900, cx: 0.2, cy: 0.5, dragTo: { cx: 0.8, cy: 0.5, durationMs: 1000 } };
	const dragRequest = {
		...track,
		title: "Drag test",
		targets: [drag, { timeMs: 2600, cx: 0.3, cy: 0.5 }],
	};
	for (const invalid of [
		[{ ...drag, click: true }, points[1]],
		[drag, points[1]],
		[points[0], { ...drag, timeMs: 3300 }],
	]) {
		assert.ok((await call("set_pointer_track", { ...dragRequest, targets: invalid })).isError);
	}
	const dragged = await data("set_pointer_track", dragRequest);
	const src = JSON.parse(await readFile(join(dir, dragged.name), "utf8")).videoPath;
	const events = JSON.parse(await readFile(src + ".cursor.json", "utf8"));
	assert.deepEqual(
		events
			.filter((p) => p.interactionType !== "move")
			.map((p) => [p.interactionType, p.timeMs, p.cx]),
		[
			["click", 900, 0.2],
			["mouseup", 1900, 0.8],
		],
	);
	assert.ok(events.every((p, i) => i === 0 || events[i - 1].timeMs < p.timeMs));
	const held = events.filter((p) => p.timeMs >= 900 && p.timeMs <= 1900);
	assert.ok(
		held.length > 40 &&
			held.every((p, i) => p.cy === 0.5 && (i === 0 || p.cx >= held[i - 1].cx)),
	);
	const files = await readdir(dir);
	assert.ok((await call("set_pointer_track", track)).isError);
	assert.deepEqual(await readdir(dir), files);
});

test(
	"managed MCP checks disconnects, rejects stale overlays and limits live commands",
	{ skip: process.platform !== "darwin" },
	async (t) => {
		const { createServer } = await import("node:net");
		const { randomUUID } = await import("node:crypto");
		const dir = await mkdtemp("/tmp/recordly-live-");
		const socket = join(dir, "editor.sock");
		const revision = randomUUID();
		const requests = [];
		const server = createServer((client) => {
			let text = "";
			client.on("data", (chunk) => {
				text += chunk;
				if (!text.includes("\n")) return;
				const req = JSON.parse(text);
				requests.push(req);
				client.end(
					JSON.stringify(
						req.kind === "inspect"
							? { revision, clips: [{ startMs: 0, endMs: 3000 }] }
							: { applied: req.edit?.action },
					),
				);
			});
		});
		const client = new Client({ name: "test", version: "1" });
		t.after(async () => {
			await client.close();
			server.close();
			await rm(dir, { recursive: true, force: true });
		});
		await new Promise((resolve) => server.listen(socket, resolve));
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [join(import.meta.dirname, "server.mjs"), dir, dir],
				env: { RECORDLY_EDITOR_SOCKET: socket, RECORDLY_AGENT_TOKEN: randomUUID() },
			}),
		);
		const call = (name, args = {}) => client.callTool({ name, arguments: args });
		assert.match(client.getInstructions(), /500 ms later/);
		assert.ok((await call("list_projects")).isError);
		await writeFile(join(dir, "enabled"), "enabled");
		const edit = {
			action: "add_overlays",
			items: [
				{
					type: "text",
					text: "Hello",
					startMs: 0,
					endMs: 1600,
					x: 20,
					y: 30,
					width: 60,
					height: 10,
				},
			],
		};
		assert.ok((await call("edit_timeline", { revision: randomUUID(), edit })).isError);
		assert.ok((await call("edit_timeline", { revision, edit: { action: "unknown" } })).isError);
		assert.equal(requests.length, 1);
		assert.ok(!(await call("edit_timeline", { revision, edit })).isError);
		assert.equal(requests.at(-1).edit.regions[0].textContent, "Hello");
		const control = (edit) => call("control_editor", { revision, edit });
		await symlink(join(dir, "enabled"), join(dir, "link.recordly"));
		for (const edit of [
			{ action: "open", name: "../external.recordly" },
			{ action: "open", name: "link.recordly" },
			{ action: "panel", panel: "publish" },
		]) {
			assert.ok((await control(edit)).isError);
		}
		assert.ok(!(await control({ action: "panel", panel: "cursor" })).isError);
		assert.equal(requests.at(-1).edit.panel, "cursor");
		await writeFile(join(dir, "logo.png"), Buffer.from("89504e470d0a1a0a", "hex"));
		const image = {
			type: "image",
			file: "logo.png",
			startMs: 0,
			endMs: 1000,
			x: 0,
			y: 0,
			width: 20,
			height: 20,
		};
		assert.ok(
			!(
				await call("edit_timeline", {
					revision,
					edit: { action: "add_overlays", items: [image] },
				})
			).isError,
		);
		const [region] = requests.at(-1).edit.regions;
		assert.match(region.imageContent, /^data:image\/png;base64,/);
		assert.equal(region.content, undefined);
		const beforeExport = requests.length;
		await call("export_mp4", { revision, outputPath: "invalid" });
		assert.equal(requests.length, beforeExport + 1);
		assert.equal(requests.at(-1).kind, "export");
		assert.equal(requests.at(-1).outputPath, undefined);
		await rm(join(dir, "enabled"));
		assert.ok((await call("get_editor_state")).isError);
	},
);

test("a volume without hard links can publish once even when staging cleanup fails", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "recordly-no-links-"));
	const client = new Client({ name: "test", version: "1" });
	t.after(async () => {
		await client.close();
		await rm(dir, { recursive: true, force: true });
	});
	// Inject filesystem errors only in this server process. Use real files for
	// exclusive creation, collisions and the final content check.
	const preload = join(dir, "no-links.mjs");
	await writeFile(
		preload,
		`
		import fs from "node:fs/promises";
		import { syncBuiltinESMExports } from "node:module";
		fs.link = async () => { throw Object.assign(Error(), {code: "ENOTSUP"}); };
		fs.unlink = async () => { throw Object.assign(Error(), {code: "EBUSY"}); };
		syncBuiltinESMExports();
	`,
	);
	const name = "Source.recordly";
	await writeFile(
		join(dir, name),
		JSON.stringify({ version: 2, videoPath: "source.mp4", editor: {} }),
	);
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [
				"--import",
				pathToFileURL(preload).href,
				join(import.meta.dirname, "server.mjs"),
				dir,
			],
			stderr: "pipe",
		}),
	);
	const inspect = await client.callTool({ name: "inspect_project", arguments: { name } });
	const { revision } = JSON.parse(inspect.content[0].text);
	const save = (padding) =>
		client.callTool({
			name: "save_edited_copy",
			arguments: { name, revision, title: "New", changes: { padding } },
		});
	const attempts = await Promise.all([save(10), save(20)]);
	const successes = attempts.filter((result) => !result.isError);
	assert.equal(successes.length, 1);
	const collision = attempts.find((result) => result.isError);
	assert.ok(collision.isError);
	assert.match(collision.content[0].text, /unused title/);
	const published = JSON.parse(await readFile(join(dir, "New.recordly"), "utf8"));
	assert.equal(published.editor.padding.left, attempts[0].isError ? 20 : 10);
});
