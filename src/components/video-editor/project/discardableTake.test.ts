import { describe, expect, it } from "vitest";
import { isDiscardableTake } from "./discardableTake";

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
