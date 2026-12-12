import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CursorSettings } from "./CursorSettings";
import { resolveSettingsPanelProps } from "./settingsPanelDefaults";

vi.mock("@/components/video-editor/videoPlayback/cursorRenderer", () => ({
	getCursorStylePreview: vi.fn(async () => ({ url: "preview", offsetX: 0, offsetY: 0 })),
}));

vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({ locale: "en", t: (key: string, fallback?: string) => fallback || key }),
	useScopedT: () => (key: string, fallback?: string) => fallback || key,
}));

afterEach(() => {
	vi.restoreAllMocks();
});

const cursor = {
	lastCursorBounceStrength: { current: 1 },
	cursorPreviewUrls: {},
	showDevMotionControls: false,
	cursorStyleOptions: [],
	resetCursorSection: vi.fn(),
};

function render(advanced: boolean, cursorZoomScaling?: number) {
	const props = resolveSettingsPanelProps({
		selected: "wallpaper.png",
		aspectRatio: "native",
		onWallpaperChange: vi.fn(),
		advanced,
		...(cursorZoomScaling === undefined ? {} : { cursorZoomScaling }),
	});
	return renderToStaticMarkup(<CursorSettings {...props} cursor={cursor} />);
}

function getZoomScalingInput(markup: string) {
	const slider = markup.split('aria-label="Grow with zoom"')[1] ?? "";
	return slider.match(/<input[^>]*>/)?.[0] ?? "";
}

describe("cursor zoom scaling control", () => {
	it("shows the slider in basic and advanced mode", () => {
		for (const advanced of [false, true]) {
			expect(render(advanced)).toContain('aria-label="Grow with zoom"');
		}
	});

	it("defaults to a constant-size cursor and reflects the saved amount", () => {
		expect(getZoomScalingInput(render(false))).toMatch(/value="0"/);
		const input = getZoomScalingInput(render(false, 0.4));
		expect(input).toMatch(/value="0.4"/);
		expect(input).toMatch(/max="1"/);
	});

	it("explains that Off keeps a constant size and 100% restores the old look", () => {
		const markup = render(false);
		expect(markup).toContain("Off keeps the cursor the same size in every zoom.");
		expect(markup).toContain("At 100%, it is magnified with the video");
	});
});
