import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DrawingStroke } from "../../../src/shared/drawingStrokes";

vi.mock("electron", () => ({ app: { getPath: vi.fn(() => os.tmpdir()) } }));
vi.mock("../utils", () => ({
	getTelemetryPathForVideo: (videoPath: string) => `${videoPath}.cursor.json`,
	parseJsonWithByteOrderMark: (value: string) => JSON.parse(value.replace(/^\uFEFF/, "")),
	getScreen: vi.fn(() => ({
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
		getPrimaryDisplay: () => ({
			scaleFactor: 1,
			bounds: { x: 0, y: 0, width: 100, height: 100 },
		}),
		getAllDisplays: () => [],
		getDisplayNearestPoint: () => ({
			scaleFactor: 1,
			bounds: { x: 0, y: 0, width: 100, height: 100 },
		}),
		dipToScreenPoint: (point: unknown) => point,
	})),
}));

const stroke: DrawingStroke = {
	tool: "arrow",
	color: "#0a84ff",
	width: 0.005,
	points: [
		[0.1, 0.2],
		[0.6, 0.7],
	],
	startMs: 1200,
	endMs: 1600,
	removedMs: 5200,
};

let directory: string;
let videoPath: string;

beforeEach(async () => {
	directory = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-drawings-"));
	videoPath = path.join(directory, "recording.mp4");
});

afterEach(async () => {
	await fs.rm(directory, { recursive: true, force: true });
});

describe("recorded drawings in the cursor sidecar", () => {
	it("keeps the drawings when the editor rewrites the cursor samples", async () => {
		const { writeCursorTelemetry, readRecordedDrawings } = await import("./telemetry");
		const sidecar = `${videoPath}.cursor.json`;
		await fs.writeFile(
			sidecar,
			JSON.stringify({
				version: 2,
				samples: [{ timeMs: 0, cx: 0.1, cy: 0.1 }],
				drawings: [stroke],
			}),
		);

		await writeCursorTelemetry(videoPath, [{ timeMs: 10, cx: 0.5, cy: 0.5 }]);

		expect(await readRecordedDrawings(videoPath)).toEqual([stroke]);
		const saved = JSON.parse(await fs.readFile(sidecar, "utf-8"));
		expect(saved.samples).toHaveLength(1);
		expect(saved.samples[0].timeMs).toBe(10);
	});

	it("preserves both marker types and drawings when replacing or clearing cursor positions", async () => {
		const { writeCursorTelemetry } = await import("./telemetry");
		const file = videoPath + ".cursor.json";
		const shortcut = {
			timeMs: 12,
			cx: 0.5,
			cy: 0.5,
			shortcut: { command: "copy", primary: "Cmd" },
		};
		const zoom = { timeMs: 16, cx: 0.4, cy: 0.2, interactionType: "manual-zoom" };
		await fs.writeFile(
			file,
			JSON.stringify({ version: 2, samples: [shortcut, zoom], drawings: [stroke] }),
		);
		const pointer = { timeMs: 14, cx: 0.2, cy: 0.5 };
		await writeCursorTelemetry(videoPath, [pointer]);
		expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({
			samples: [shortcut, pointer, zoom],
			drawings: [stroke],
		});
		await writeCursorTelemetry(videoPath, []);
		expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({
			samples: [shortcut, zoom],
			drawings: [stroke],
		});
	});

	it("still removes the sidecar when there are no samples and no drawings", async () => {
		const { writeCursorTelemetry } = await import("./telemetry");
		const sidecar = `${videoPath}.cursor.json`;
		await fs.writeFile(sidecar, JSON.stringify({ version: 2, samples: [] }));

		await writeCursorTelemetry(videoPath, []);

		await expect(fs.access(sidecar)).rejects.toThrow();
	});

	it("keeps a sidecar that only holds drawings", async () => {
		const { writeCursorTelemetry, readRecordedDrawings } = await import("./telemetry");
		await fs.writeFile(
			`${videoPath}.cursor.json`,
			JSON.stringify({ version: 2, samples: [], drawings: [stroke] }),
		);

		await writeCursorTelemetry(videoPath, []);

		expect(await readRecordedDrawings(videoPath)).toEqual([stroke]);
	});

	it("keeps drawings from a sidecar that starts with a byte order mark", async () => {
		const { writeCursorTelemetry, readRecordedDrawings } = await import("./telemetry");
		await fs.writeFile(
			`${videoPath}.cursor.json`,
			`\uFEFF${JSON.stringify({ version: 2, samples: [], drawings: [stroke] })}`,
		);

		await writeCursorTelemetry(videoPath, []);

		expect(await readRecordedDrawings(videoPath)).toEqual([stroke]);
	});

	it("refuses to delete or replace a sidecar when its contents cannot be parsed", async () => {
		const { writeCursorTelemetry } = await import("./telemetry");
		const sidecar = videoPath + ".cursor.json";
		await fs.writeFile(sidecar, "not json");
		for (const samples of [[], [{ timeMs: 10, cx: 0.5, cy: 0.5 }]]) {
			await expect(writeCursorTelemetry(videoPath, samples)).rejects.toThrow();
			expect(await fs.readFile(sidecar, "utf-8")).toBe("not json");
		}
	});

	it("returns no drawings for a missing or damaged sidecar", async () => {
		const { readRecordedDrawings } = await import("./telemetry");
		expect(await readRecordedDrawings(videoPath)).toEqual([]);
		await fs.writeFile(`${videoPath}.cursor.json`, "not json");
		expect(await readRecordedDrawings(videoPath)).toEqual([]);
	});
});
