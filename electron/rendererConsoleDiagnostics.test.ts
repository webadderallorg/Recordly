import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createRendererConsoleRecorder,
	formatRendererConsoleEntry,
	type RendererConsoleMessage,
} from "./rendererConsoleDiagnostics";

const at = new Date("2026-11-30T01:02:03.000Z");
const warning = (message: string, extra: Partial<RendererConsoleMessage> = {}) =>
	({ level: "warning", message, surface: "editor", ...extra }) as RendererConsoleMessage;

describe("formatRendererConsoleEntry", () => {
	it("matches the renderer's first line and keeps only the source file name", () => {
		expect(
			formatRendererConsoleEntry(
				warning("[CursorRenderer] Failed to load cursor image for: macos/text", {
					sourceId: "file:///Users/tester/Recordly.app/Contents/assets/index-abc.js?v=2",
					lineNumber: 42,
				}),
				at,
			),
		).toBe(
			"2026-11-30T01:02:03.000Z warn: [editor] [CursorRenderer] Failed to load cursor image for: macos/text\n    at index-abc.js:42",
		);
	});

	it("labels errors and shortens very long messages", () => {
		const entry = formatRendererConsoleEntry(
			{ level: "error", message: "x".repeat(5000), surface: "home" },
			at,
		);
		expect(entry.startsWith("2026-11-30T01:02:03.000Z error: [home] xxx")).toBe(true);
		expect(entry.length).toBeLessThan(2100);
	});
});

describe("createRendererConsoleRecorder", () => {
	let now: number;
	let written: string[];
	let recorder: ReturnType<typeof createRendererConsoleRecorder>;
	beforeEach(() => {
		vi.useFakeTimers();
		now = at.getTime();
		written = [];
		recorder = createRendererConsoleRecorder(
			(entries) => written.push(...entries),
			() => now,
		);
	});
	afterEach(() => vi.useRealTimers());

	it("records Chromium and worker warnings and errors but not info or debug", () => {
		recorder.record({ level: "info", message: "hello", surface: "editor" });
		recorder.record({ level: "debug", message: "trace", surface: "editor" });
		recorder.record({
			level: "error",
			message:
				"Creating a worker from 'blob:…' violates the following Content Security Policy directive",
			surface: "editor",
		});
		recorder.record(
			warning("demuxer stalled", { sourceId: "http://x/wasm/web-demuxer-worker.js" }),
		);
		recorder.flush();
		expect(written).toEqual([
			expect.stringContaining("error: [editor] Creating a worker"),
			expect.stringContaining("demuxer stalled\n    at web-demuxer-worker.js"),
		]);
	});

	it("writes after a short delay without an explicit flush", () => {
		recorder.record(warning("late"));
		expect(written).toEqual([]);
		vi.advanceTimersByTime(250);
		expect(written).toEqual([expect.stringContaining("late")]);
	});

	it("collapses a per-frame message and reports how often it repeated", () => {
		for (let frame = 0; frame < 500; frame++) {
			recorder.record(warning(`frame ${frame} upload failed`));
			now += 100;
		}
		recorder.flush();
		expect(written).toHaveLength(1);
		now = at.getTime() + 61_000;
		recorder.record(warning("frame 900 upload failed"));
		recorder.flush();
		expect(written).toHaveLength(2);
		expect(written[1]).toContain("repeated 499 more times in the previous minute");
	});

	it("caps distinct messages a minute and says how many were dropped", () => {
		for (let index = 0; index < 60; index++)
			recorder.record(
				warning(
					`distinct ${String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26))}`,
				),
			);
		recorder.flush();
		expect(written).toHaveLength(40);
		now += 60_000;
		recorder.record(warning("after the burst"));
		recorder.flush();
		expect(written.at(-1)).toContain("20 other console messages were dropped before this one");
	});

	it("keeps recording when writing fails", () => {
		const failing = createRendererConsoleRecorder(() => {
			throw new Error("disk full");
		});
		failing.record(warning("one"));
		expect(() => failing.flush()).not.toThrow();
	});
});
