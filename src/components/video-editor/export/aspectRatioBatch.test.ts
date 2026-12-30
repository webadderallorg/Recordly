import { describe, expect, it, vi } from "vitest";
import {
	type AspectRatioBatchItem,
	type AspectRatioBatchStatus,
	buildAspectRatioBatchPlan,
	deriveBatchSiblingFileName,
	getAspectRatioFileSuffix,
	getBatchItemFileName,
	getBatchProgressPercent,
	isSameExportProject,
	runAspectRatioBatch,
} from "./aspectRatioBatch";

describe("buildAspectRatioBatchPlan", () => {
	it("keeps a single unsuffixed export when no extra ratio is selected", () => {
		expect(buildAspectRatioBatchPlan("16:9", [])).toEqual([
			{ aspectRatio: "16:9", suffix: "" },
		]);
		expect(buildAspectRatioBatchPlan("native", ["native"])).toEqual([
			{ aspectRatio: "native", suffix: "" },
		]);
	});

	it("exports the current ratio first, then each extra once", () => {
		expect(buildAspectRatioBatchPlan("16:9", ["9:16", "16:9", "1:1", "9:16"])).toEqual([
			{ aspectRatio: "16:9", suffix: "16x9" },
			{ aspectRatio: "9:16", suffix: "9x16" },
			{ aspectRatio: "1:1", suffix: "1x1" },
		]);
	});

	it("names the automatic ratio and keeps custom ratios", () => {
		expect(buildAspectRatioBatchPlan("native", ["3:2"])).toEqual([
			{ aspectRatio: "native", suffix: "original" },
			{ aspectRatio: "3:2", suffix: "3x2" },
		]);
	});

	it("ignores invalid ratios", () => {
		expect(buildAspectRatioBatchPlan("1:1", ["0:5", "wide", "16/9"])).toEqual([
			{ aspectRatio: "1:1", suffix: "" },
		]);
	});
});

describe("batch file names", () => {
	const wide: AspectRatioBatchItem = { aspectRatio: "16:9", suffix: "16x9" };
	const tall: AspectRatioBatchItem = { aspectRatio: "9:16", suffix: "9x16" };

	it("uses the ratio as a file-safe suffix", () => {
		expect(getAspectRatioFileSuffix("4:5")).toBe("4x5");
		expect(getBatchItemFileName("Demo: v2", "mp4", tall)).toBe("Demo- v2-9x16.mp4");
		expect(getBatchItemFileName("", "mp4", wide)).toBe("Untitled Project-16x9.mp4");
		expect(getBatchItemFileName("Demo", "mp4", { aspectRatio: "16:9", suffix: "" })).toBe(
			"Demo.mp4",
		);
	});

	it("derives later names from the name chosen for the first file", () => {
		expect(
			deriveBatchSiblingFileName("/Users/me/Movies/Demo-16x9.mp4", wide, tall, "mp4"),
		).toBe("Demo-9x16.mp4");
		expect(deriveBatchSiblingFileName("C:\\Videos\\Launch-16x9 2.mp4", wide, tall, "mp4")).toBe(
			"Launch-9x16.mp4",
		);
	});

	it("appends the suffix when the user renamed the first file", () => {
		expect(deriveBatchSiblingFileName("/tmp/Final cut.mp4", wide, tall, "mp4")).toBe(
			"Final cut-9x16.mp4",
		);
		expect(deriveBatchSiblingFileName("/tmp/16x9-teaser.mp4", wide, tall, "mp4")).toBe(
			"16x9-teaser-9x16.mp4",
		);
	});
});

describe("getBatchProgressPercent", () => {
	it("passes single exports through", () => {
		expect(getBatchProgressPercent(0, 1, 42)).toBe(42);
	});

	it("spreads each file over its share of the total", () => {
		expect(getBatchProgressPercent(0, 2, 50)).toBe(25);
		expect(getBatchProgressPercent(1, 2, 0)).toBe(50);
		expect(getBatchProgressPercent(2, 4, 50)).toBe(62.5);
		expect(getBatchProgressPercent(3, 3, 100)).toBe(100);
	});

	it("clamps invalid item progress", () => {
		expect(getBatchProgressPercent(1, 2, Number.NaN)).toBe(50);
		expect(getBatchProgressPercent(1, 2, 140)).toBe(100);
	});
});

describe("runAspectRatioBatch", () => {
	const plan = buildAspectRatioBatchPlan("16:9", ["1:1", "9:16"]);

	it("runs every file in order", async () => {
		const runItem = vi.fn(async (): Promise<AspectRatioBatchStatus> => "saved");
		await expect(runAspectRatioBatch(plan, runItem)).resolves.toEqual({
			completed: 3,
			total: 3,
			stopped: null,
		});
		expect(runItem.mock.calls.map(([item, index]) => [item.aspectRatio, index])).toEqual([
			["16:9", 0],
			["1:1", 1],
			["9:16", 2],
		]);
	});

	it("stops the remaining files after a cancel", async () => {
		let cancelled = false;
		const runItem = vi.fn(async (_item: AspectRatioBatchItem, index: number) => {
			if (index === 1) {
				cancelled = true;
				return "cancelled" as const;
			}
			return "saved" as const;
		});
		await expect(runAspectRatioBatch(plan, runItem, () => cancelled)).resolves.toEqual({
			completed: 1,
			total: 3,
			stopped: "cancelled",
		});
		expect(runItem).toHaveBeenCalledTimes(2);
	});

	it("does not start the next file when cancelled between files", async () => {
		let cancelled = false;
		const runItem = vi.fn(async () => {
			cancelled = true;
			return "saved" as const;
		});
		await expect(runAspectRatioBatch(plan, runItem, () => cancelled)).resolves.toEqual({
			completed: 1,
			total: 3,
			stopped: "cancelled",
		});
		expect(runItem).toHaveBeenCalledTimes(1);
	});

	it("stops after a failed or unsaved file", async () => {
		const runItem = vi.fn(async () => "failed" as const);
		await expect(runAspectRatioBatch(plan, runItem)).resolves.toEqual({
			completed: 0,
			total: 3,
			stopped: "failed",
		});
		expect(runItem).toHaveBeenCalledTimes(1);
	});
});

describe("isSameExportProject", () => {
	const first = {
		videoPath: "/videos/demo.mp4",
		projectId: "a",
		projectPath: "/p/demo.recordly",
	};

	it("matches the project the batch started with", () => {
		expect(isSameExportProject(first, { ...first })).toBe(true);
	});

	it("rejects another video or another project of the same video", () => {
		expect(isSameExportProject(first, { ...first, videoPath: "/videos/other.mp4" })).toBe(
			false,
		);
		expect(isSameExportProject(first, { ...first, projectId: "b" })).toBe(false);
		expect(isSameExportProject(first, { ...first, projectPath: "/p/copy.recordly" })).toBe(
			false,
		);
	});

	it("keeps going when an untitled project gets saved mid-run", () => {
		expect(isSameExportProject({ videoPath: first.videoPath }, { ...first })).toBe(true);
	});
});
