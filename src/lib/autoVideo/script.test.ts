import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
	AUTO_VIDEO_DEFAULTS,
	AUTO_VIDEO_LIMITS,
	parseAutoVideoScript,
	parseKeyCombo,
	SINGLE_CHARACTER_KEYS,
	validateAutoVideoScript,
} from "./script";

function errorsFor(input: unknown) {
	const result = validateAutoVideoScript(input);
	return result.ok ? [] : result.errors;
}

function script(steps: unknown[], extra: Record<string, unknown> = {}) {
	return { version: 1, steps, ...extra };
}

describe("validateAutoVideoScript", () => {
	it("accepts every step type and fills in defaults", () => {
		const result = validateAutoVideoScript(
			script(
				[
					{ type: "open", url: "https://github.com/new" },
					{ type: "open", app: "Safari" },
					{ type: "move", x: 10, y: 20 },
					{ type: "click", x: -1440, y: 300.5, comment: "secondary display" },
					{ type: "click", x: 5, y: 5, button: "right", count: 2, moveDurationMs: 0 },
					{ type: "type", text: "hello world" },
					{ type: "type", text: "  " },
					{ type: "key", combo: "Cmd+Shift+4" },
					{ type: "scroll", dy: -5 },
					{ type: "wait", ms: 1500 },
					{ type: "zoom" },
				],
				{ name: "  Demo  " },
			),
		);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.script.name).toBe("Demo");
		expect(result.script.stepDelayMs).toBe(AUTO_VIDEO_DEFAULTS.stepDelayMs);
		expect(result.script.steps).toEqual([
			{ type: "open", url: "https://github.com/new" },
			{ type: "open", app: "Safari" },
			{ type: "move", x: 10, y: 20, durationMs: AUTO_VIDEO_DEFAULTS.moveDurationMs },
			{
				type: "click",
				x: -1440,
				y: 300.5,
				button: "left",
				count: 1,
				moveDurationMs: AUTO_VIDEO_DEFAULTS.moveDurationMs,
			},
			{ type: "click", x: 5, y: 5, button: "right", count: 2, moveDurationMs: 0 },
			{ type: "type", text: "hello world", delayMs: AUTO_VIDEO_DEFAULTS.typeDelayMs },
			{ type: "type", text: "  ", delayMs: AUTO_VIDEO_DEFAULTS.typeDelayMs },
			{ type: "key", combo: { key: "4", modifiers: ["shift", "cmd"] } },
			{ type: "scroll", dx: 0, dy: -5 },
			{ type: "wait", ms: 1500 },
			{ type: "zoom" },
		]);
	});

	it("reads export options", () => {
		const result = validateAutoVideoScript(
			script([{ type: "zoom" }], {
				export: false,
				output: " videos/demo.MP4 ",
				exportQuality: "source",
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.script).toMatchObject({
			export: false,
			output: "videos/demo.MP4",
			exportQuality: "source",
		});

		expect(
			errorsFor(
				script([{ type: "zoom" }], {
					export: "yes",
					output: "demo.mov",
					exportQuality: "4k",
				}),
			),
		).toEqual([
			"export must be true or false",
			"output must end in .mp4",
			"exportQuality must be one of medium, good, high, source",
		]);
		expect(errorsFor(script([{ type: "zoom" }], { output: " " }))).toEqual([
			"output must be a non-empty file path",
		]);
	});

	it("rejects non-object scripts and wrong versions", () => {
		expect(errorsFor([])).toEqual(["script must be a JSON object"]);
		expect(errorsFor({ version: 2, steps: [{ type: "zoom" }] })).toEqual(["version must be 1"]);
	});

	it("requires a non-empty, bounded step list", () => {
		expect(errorsFor({ version: 1 })).toEqual(["steps must be a non-empty list"]);
		expect(errorsFor(script([]))).toEqual(["steps must be a non-empty list"]);
		const tooMany = Array.from({ length: AUTO_VIDEO_LIMITS.maxSteps + 1 }, () => ({
			type: "zoom",
		}));
		expect(errorsFor(script(tooMany))).toEqual([
			`steps must have at most ${AUTO_VIDEO_LIMITS.maxSteps} entries`,
		]);
	});

	it("reports every problem with its location", () => {
		expect(
			errorsFor(
				script(
					[
						"click",
						{ type: "teleport" },
						{ type: "click", x: "10", y: Number.NaN },
						{ type: "wait" },
						{ type: "move", x: 1, y: 1, speed: 3 },
					],
					{ stepDelayMs: -1, extra: true },
				),
			),
		).toEqual([
			"extra is not a script field",
			"stepDelayMs must be a whole number from 0 to 600000",
			"steps[0] must be an object",
			"steps[1].type must be one of open, move, click, type, key, scroll, wait, zoom",
			"steps[2].x must be a number",
			"steps[2].y must be a number",
			"steps[3].ms must be a whole number from 0 to 600000",
			'steps[4].speed is not allowed on a "move" step',
		]);
	});

	it("requires exactly one of url or app on open steps", () => {
		expect(errorsFor(script([{ type: "open" }]))).toEqual([
			'steps[0].url or "app" is required, but not both',
		]);
		expect(errorsFor(script([{ type: "open", url: "https://a.com", app: "Safari" }]))).toEqual([
			'steps[0].url or "app" is required, but not both',
		]);
		expect(errorsFor(script([{ type: "open", url: "github.com" }]))).toEqual([
			"steps[0].url must be a full URL such as https://example.com",
		]);
		expect(errorsFor(script([{ type: "open", app: " " }]))).toEqual([
			"steps[0].app must be a non-empty string",
		]);
	});

	it("validates click, type, key and scroll options", () => {
		expect(
			errorsFor(
				script([
					{ type: "click", x: 1, y: 1, button: "side", count: 4 },
					{ type: "type", text: "" },
					{ type: "key", combo: "hyper+k" },
					{ type: "scroll" },
				]),
			),
		).toEqual([
			"steps[0].button must be one of left, right, middle",
			"steps[0].count must be a whole number from 1 to 3",
			"steps[1].text must be a non-empty string",
			'steps[2].combo "hyper+k" is not a key combo such as cmd+shift+4 or enter',
			'steps[3].dy or "dx" is required',
		]);
	});
});

describe("parseKeyCombo", () => {
	it("normalises modifier aliases and order", () => {
		expect(parseKeyCombo("option+command+ctrl+Space")).toEqual({
			key: "space",
			modifiers: ["ctrl", "alt", "cmd"],
		});
		expect(parseKeyCombo("Return")).toEqual({ key: "enter", modifiers: [] });
		expect(parseKeyCombo("cmd + a")).toEqual({ key: "a", modifiers: ["cmd"] });
		expect(parseKeyCombo("f12")).toEqual({ key: "f12", modifiers: [] });
	});

	it("supports the plus key", () => {
		expect(parseKeyCombo("cmd++")).toEqual({ key: "+", modifiers: ["cmd"] });
		expect(parseKeyCombo("+")).toEqual({ key: "+", modifiers: [] });
	});

	it("rejects unknown keys, unknown or repeated modifiers, and empty parts", () => {
		expect(parseKeyCombo("cmd+banana")).toBeNull();
		expect(parseKeyCombo("hyper+a")).toBeNull();
		expect(parseKeyCombo("cmd+command+a")).toBeNull();
		expect(parseKeyCombo("cmd+")).toBeNull();
		expect(parseKeyCombo("")).toBeNull();
		expect(parseKeyCombo("a+cmd")).toBeNull();
	});

	it("rejects single characters the input helper can't press", () => {
		expect(parseKeyCombo("cmd+§")).toBeNull();
		expect(parseKeyCombo("alt+é")).toBeNull();
		expect(parseKeyCombo("ctrl+ü")).toBeNull();
		expect(parseKeyCombo("cmd+?")).toEqual({ key: "?", modifiers: ["cmd"] });
	});

	it("accepts exactly the single-character keys the Swift helper can press", () => {
		const swift = readFileSync(
			new URL("../../../electron/native/AutoVideoInputDriver.swift", import.meta.url),
			"utf8",
		);
		const table = (name: string) => {
			const body = swift.match(
				new RegExp(`let ${name}: \\[[^\\]]+\\] = \\[([\\s\\S]*?)\\n\\]`),
			)?.[1];
			if (!body) throw new Error(`${name} not found in AutoVideoInputDriver.swift`);
			// Match whole `"key": value` pairs so an escaped value can't be misread as a key.
			return Array.from(
				body.matchAll(/"((?:\\.|[^"\\])*)"\s*:\s*(?:"(?:\\.|[^"\\])*"|0x[0-9A-Fa-f]+)/g),
				([, key]) => key.replace(/\\(.)/g, "$1"),
			);
		};
		const helperKeys = [...table("keyCodes"), ...table("shiftedCharacters")].filter(
			(key) => key.length === 1,
		);
		expect(new Set(helperKeys)).toEqual(SINGLE_CHARACTER_KEYS);
	});
});

describe("parseAutoVideoScript", () => {
	it("parses JSON text", () => {
		const result = parseAutoVideoScript('{"version":1,"steps":[{"type":"zoom"}]}');
		expect(result).toEqual({
			ok: true,
			script: {
				version: 1,
				stepDelayMs: AUTO_VIDEO_DEFAULTS.stepDelayMs,
				export: true,
				exportQuality: "good",
				steps: [{ type: "zoom" }],
			},
		});
	});

	it("reports invalid JSON", () => {
		const result = parseAutoVideoScript("{nope");
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatch(/^script is not valid JSON: /);
	});
});
