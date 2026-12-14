import { describe, expect, it } from "vitest";
import { discardOutcome, isDiscardableTake, isTakeTrashed } from "./discardableTake";

describe("isDiscardableTake", () => {
	it("accepts auto-named recordings on POSIX, Windows and file URLs", () => {
		expect(isDiscardableTake("/home/u/Recordings/recording-1.webm")).toBe(true);
		expect(isDiscardableTake("C:\\Users\\u\\Recordings\\recording-1.mp4")).toBe(true);
		expect(isDiscardableTake("file:///C:/Users/u/recording-1.mp4")).toBe(true);
	});

	it("rejects imported media, project files and empty values", () => {
		expect(isDiscardableTake("/home/u/Videos/my-recording-1.mp4")).toBe(false);
		expect(isDiscardableTake("C:\\Users\\u\\recording-dir\\clip.mp4")).toBe(false);
		expect(isDiscardableTake("")).toBe(false);
		expect(isDiscardableTake(null)).toBe(false);
	});
});

describe("discardOutcome", () => {
	const project = "/projects/recording-1.recordly";

	it("is complete only when the project left and no source was kept or failed", () => {
		expect(discardOutcome({ deleted: [project], errors: [] }, project)).toBe("complete");
		expect(discardOutcome({ deleted: [project], errors: [], sourcesKept: [] }, project)).toBe(
			"complete",
		);
	});

	it("is partial when the project left but a source stayed on disk", () => {
		expect(
			discardOutcome(
				{ deleted: [project], errors: [], sourcesKept: ["/r/recording-1.mp4"] },
				project,
			),
		).toBe("partial");
		expect(
			discardOutcome({ deleted: [project], errors: ["Could not move webcam"] }, project),
		).toBe("partial");
	});

	it("is failed when the project was not trashed", () => {
		expect(discardOutcome({ deleted: [], errors: ["locked"] }, project)).toBe("failed");
		expect(discardOutcome({ deleted: ["/projects/other.recordly"], errors: [] }, project)).toBe(
			"failed",
		);
	});
});

describe("isTakeTrashed", () => {
	it("matches the take by file name across path forms", () => {
		expect(isTakeTrashed(["C:\\r\\recording-1.mp4"], "C:/r/recording-1.mp4")).toBe(true);
	});

	it("is false when only companions moved or nothing moved", () => {
		expect(isTakeTrashed(["/r/recording-1.mic.wav"], "/r/recording-1.mp4")).toBe(false);
		expect(isTakeTrashed(undefined, "/r/recording-1.mp4")).toBe(false);
	});
});
