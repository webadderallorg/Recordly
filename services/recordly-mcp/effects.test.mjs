import { strict as assert } from "node:assert";
import test from "node:test";
import { z } from "zod";
import { registerEffects } from "./effects.mjs";

const revision = crypto.randomUUID();
let apply;
registerEffects({
	revision: z.string().uuid(),
	tool: (key, _description, schema, run, readOnly) => {
		assert.equal(key, "edit_effect");
		assert.equal(readOnly, false);
		const parsed = z.strictObject(schema);
		apply = (edit) => run(parsed.parse({ revision, edit }));
	},
	send: (command) => command,
});
test("defaults to overlay-local animation without click or pointer behavior", () => {
	const cmd = apply({
		op: "animate",
		id: "title",
		motion: { keys: [{ atMs: 0, opacity: 0 }, { atMs: 300 }] },
	});
	assert.deepEqual([cmd.kind, cmd.revision, cmd.edit.action], ["edit", revision, "effects"]);
	assert.equal(cmd.edit.motion.trigger, "start");
	assert.equal(cmd.edit.motion.anchor, "overlay");
	assert.equal(cmd.edit.motion.keys[1].opacity, 1);
});
test("only accepts bounded primitives and increasing transforms", () => {
	const draw = {
		op: "draw",
		x: 20,
		y: 10,
		width: 14,
		height: 35,
		startMs: 0,
		endMs: 1000,
		layers: [
			{
				kind: "line",
				stroke: 3,
				color: "#8794ffee",
				points: [
					{ x: 0, y: 0 },
					{ x: 100, y: 100 },
				],
			},
		],
	};
	assert.equal(apply(draw).edit.layers.length, 1);
	for (const layers of [
		[{ kind: "html", text: "<script/>" }],
		[{ ...draw.layers[0], color: "url(https://domain)" }],
		Array(33).fill(draw.layers[0]),
	])
		assert.throws(() => apply({ ...draw, layers }));
	for (const keys of [
		[{ atMs: 0 }, { atMs: 0 }],
		[{ atMs: 0 }, { atMs: 3, scale: 999 }],
		[{ atMs: 0 }, { atMs: 200, script: "test" }],
	])
		assert.throws(() => apply({ ...draw, motion: { keys } }));
});
