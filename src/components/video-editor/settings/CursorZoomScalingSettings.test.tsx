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
	const slider = markup.split('aria-label="Keep cursor size constant"')[1] ?? "";
	return slider.match(/<input[^>]*>/)?.[0] ?? "";
}

describe("cursor zoom scaling control", () => {
	it("shows the constant-size slider only in Advanced", () => {
		expect(render(false)).not.toContain("Keep cursor size constant");
		expect(render(true)).toContain('aria-label="Keep cursor size constant"');
	});
	it("defaults to 0% constant size and displays the inverse of saved zoom scaling", () => {
		expect(getZoomScalingInput(render(true))).toContain('value="0"');
		expect(getZoomScalingInput(render(true, 0))).toContain('value="100"');
		expect(getZoomScalingInput(render(true, 0.4))).toContain('value="60"');
	});
});
