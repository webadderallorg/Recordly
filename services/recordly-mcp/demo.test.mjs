import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { registerDemo } from "./demo.mjs";

function setup(result) {
	const calls = [],
		projects = [];
	let run;
	registerDemo({
		title: z.string(),
		media: "media",
		ProjectError: Error,
		send: async (command) => {
			calls.push(command);
			return result;
		},
		create: async (...args) => {
			projects.push(args);
			return { name: "demo.recordly" };
		},
		tool(key, description, shape, handler, readOnly) {
			assert.equal(key, "record_demo");
			assert.equal(readOnly, false);
			run = async (args) => handler(z.object(shape).parse(args));
		},
	});
	return { run, calls, projects };
}
test("one isolated demo records actual action times and produces a single editable project", async () => {
	const result = {
		file: "demo-" + randomUUID() + ".mp4",
		durationMs: 5890,
		actions: [{ pressMs: 1900, releaseMs: 2800 }],
	};
	const { run, calls, projects } = setup(result);
	const args = {
		title: "demo",
		url: "recordly:demo",
		steps: [
			{ action: "click", target: "#options" },
			{ action: "drag", target: "#slider", to: { cx: 0.64, cy: 0.72 } },
			{ action: "scroll", deltaY: -480 },
			{ action: "press", key: "Tab" },
			{ action: "press", key: "Escape" },
		],
	};
	const response = await run(args);
	assert.deepEqual(response, { name: "demo.recordly", ...result });
	assert.equal(calls[0].kind, "demo");
	assert.equal(calls[0].script.steps[1].durationMs, 900);
	assert.deepEqual(calls[0].script.steps.slice(2), args.steps.slice(2));
	await assert.rejects(run({ ...args, steps: [{ action: "press", key: "Enter" }] }));
	assert.equal(calls.length, 1);
	assert.deepEqual(projects, [
		[join("media", result.file), 5890, "demo", undefined, { timedPointer: true }],
	]);
});
test("rejects disallowed protocols, embedded credentials and script injection before dispatch", async () => {
	const { run, calls } = setup({});
	const args = {
		title: "demo",
		url: "https://example.com",
		steps: [{ action: "click", target: "#test" }],
	};
	for (const url of [
		"file:///tmp/a",
		"http://example.com",
		"https://account@example.com",
		"https://example.com:3000",
	])
		await assert.rejects(run({ ...args, url }));
	for (const step of [
		{ action: "navigate", path: "//different.example.com" },
		{ action: "eval", code: "test" },
		{ action: "click", target: "#a", javascript: "test" },
		{ action: "type", target: "input", text: "\n" },
	])
		await assert.rejects(run({ ...args, steps: [step] }));
	assert.equal(calls.length, 0);
});
test("never creates a project for an unexpected path", async () => {
	const { run, projects } = setup({ file: "../elsewhere.mp4", durationMs: 100 });
	await assert.rejects(
		run({ title: "demo", url: "recordly:demo", steps: [{ action: "wait", durationMs: 50 }] }),
		/Invalid demo result/,
	);
	assert.equal(projects.length, 0);
});
