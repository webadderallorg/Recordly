import { describe, expect, it } from "vitest";
import {
	applyCaptionPreset,
	CAPTION_PRESETS,
	CAPTION_STYLE_OPTIONS,
	getCaptionRasterMargin,
	getCaptionWordColor,
} from "./captionPresets";
import { normalizeProjectCaptions } from "./projectCaptionsNormalization";
import { DEFAULT_AUTO_CAPTION_SETTINGS } from "./types";

describe("caption styles", () => {
	it("keeps scaled Punch glyphs inside the export raster even for a single long word", () => {
		const margin = getCaptionRasterMargin("punch", 30, 600, 630);
		expect(630 + 2 * margin.x).toBeGreaterThan(600 * 1.18);
	});
	it("preserves every style and its customizations when reopening a project", () => {
		for (const preset of CAPTION_PRESETS) {
			const settings = {
				...applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, preset.id),
				fontSize: 42,
				bottomOffset: 70,
				horizontalPosition: 23,
				maxWidth: 75,
				maxRows: 2,
				backgroundOpacity: 0.4,
				textColor: "#FFAA22",
				enabled: true,
			};
			const editor = JSON.parse(JSON.stringify({ autoCaptionSettings: settings }));
			expect(normalizeProjectCaptions(editor).normalizedAutoCaptionSettings).toEqual(
				settings,
			);
		}
	});

	it("preserves pre-style projects and uses Reveal for unknown styles without losing customizations", () => {
		for (const style of [undefined, "unknown"]) {
			const settings = { ...DEFAULT_AUTO_CAPTION_SETTINGS, style, backgroundOpacity: 0.3 };
			const result = normalizeProjectCaptions(
				JSON.parse(JSON.stringify({ autoCaptionSettings: settings })),
			);
			expect(result.normalizedAutoCaptionSettings.style).toBe(
				style === undefined ? "classic" : "reveal",
			);
			expect(result.normalizedAutoCaptionSettings.backgroundOpacity).toBe(0.3);
		}
	});

	it("keeps generation, sizing and positioning when applying another style", () => {
		const settings = {
			...DEFAULT_AUTO_CAPTION_SETTINGS,
			enabled: true,
			language: "fr",
			timelineQuickAdd: false,
			fontSize: 45,
			maxWidth: 80,
			maxRows: 3,
			bottomOffset: 8,
			horizontalPosition: 42,
		};
		for (const preset of CAPTION_PRESETS) {
			const result = applyCaptionPreset(settings, preset.id);
			for (const key of [
				"enabled",
				"language",
				"timelineQuickAdd",
				"fontSize",
				"maxWidth",
				"maxRows",
				"bottomOffset",
				"horizontalPosition",
			] as const)
				expect(result[key]).toEqual(settings[key]);
		}
	});

	it("uses readable Karaoke text when there are no acoustic word timings", () => {
		const settings = applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "karaoke");
		expect(getCaptionWordColor(settings, { isHighlighted: false, isInactive: false })).toBe(
			"#FFFFFF",
		);
		expect(getCaptionWordColor(settings, { isHighlighted: true, isInactive: false })).toBe(
			"#142000",
		);
	});
});

it("offers all 47 built-in and CapCut-Pro-style presets with unique labels, with Reveal as the complete new-recording default", () => {
	expect(CAPTION_STYLE_OPTIONS.length).toBe(CAPTION_PRESETS.length);
	expect(new Set(CAPTION_STYLE_OPTIONS.map((preset) => preset.id)).size).toBe(47);
	expect(new Set(CAPTION_STYLE_OPTIONS.map((preset) => preset.label)).size).toBe(47);
	expect(DEFAULT_AUTO_CAPTION_SETTINGS).toEqual(
		applyCaptionPreset(DEFAULT_AUTO_CAPTION_SETTINGS, "reveal"),
	);
	expect(normalizeProjectCaptions({}).normalizedAutoCaptionSettings).toEqual(
		DEFAULT_AUTO_CAPTION_SETTINGS,
	);
});
