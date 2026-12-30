import { afterEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "@/i18n/config";
import { projectLoadError } from "./projectLoadError";

const failures = [
	"EACCES: permission denied",
	"Project video file not found",
	"ENOENT: no such file",
	"Invalid project file format",
	"Failed to load video: decode error",
	"Failed to load video: IO error",
	"Unexpected disk failure",
];

afterEach(() => vi.unstubAllGlobals());

describe("project load error localization", () => {
	it.each(
		SUPPORTED_LOCALES,
	)("localizes actionable errors in %s and preserves diagnostics", (locale) => {
		vi.stubGlobal("window", { localStorage: { getItem: () => "en" } });
		const english = failures.map((failure) => projectLoadError(failure));
		vi.stubGlobal("window", { localStorage: { getItem: () => locale } });
		for (const [index, failure] of failures.entries()) {
			const message = projectLoadError(new Error(failure));
			expect(message.details).toBe(failure);
			expect(message.title).not.toContain("notifications.");
			expect(message.description).not.toContain("notifications.");
			if (locale !== "en") {
				expect(message.title).not.toBe(english[index].title);
				expect(message.description).not.toBe(english[index].description);
			}
		}
	});

	it("uses the browser failure kind with localized preview details", () => {
		vi.stubGlobal("window", { localStorage: { getItem: () => "zh-CN" } });
		const details = "无法加载视频 — preview.mp4";
		const formatFailure = projectLoadError(details, "format");
		const networkFailure = projectLoadError(details, "network");
		expect(formatFailure.title).toBe("无法播放录制文件");
		expect(networkFailure.title).toBe(formatFailure.title);
		expect(formatFailure.description).not.toBe(networkFailure.description);
		expect(formatFailure.details).toBe(details);
		expect(networkFailure.details).toBe(details);
	});
});
