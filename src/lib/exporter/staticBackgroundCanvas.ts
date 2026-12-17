import { getSceneEffectMetrics } from "@/components/video-editor/videoPlayback/sceneEffects";
import { getAssetPath, getExportableVideoUrl, getRenderableAssetUrl } from "@/lib/assetPath";
import { isVideoWallpaperSource } from "@/lib/wallpapers";
import { drawBlurredBackground } from "./backgroundBlur";
import { drawCssGradientBackground } from "./cssGradientBackground";
import { configureHighQuality2DContext, drawSourceCoverToCanvas } from "./modernFrameUtils";
import { loadExportWallpaperImage } from "./rendererMedia";

type BackgroundSize = { width: number; height: number; backgroundBlur: number };

// Paint once at output resolution so the shared renderer and Metal use the same
// crop, CSS color stops, and reflected edges around a blurred wallpaper.
export async function renderStaticBackground(
	wallpaper: string,
	config: BackgroundSize,
	signal?: AbortSignal,
) {
	const bgCanvas = document.createElement("canvas");
	bgCanvas.width = config.width;
	bgCanvas.height = config.height;
	const bgCtx = configureHighQuality2DContext(bgCanvas.getContext("2d"));

	if (!bgCtx) {
		throw new Error("Failed to get 2D context for background canvas");
	}

	if (
		wallpaper.startsWith("file://") ||
		wallpaper.startsWith("data:") ||
		wallpaper.startsWith("blob:") ||
		wallpaper.startsWith("/") ||
		wallpaper.startsWith("http")
	) {
		const img = await loadExportWallpaperImage(
			() => resolveWallpaperImageUrl(wallpaper),
			signal,
		);

		drawSourceCoverToCanvas(bgCtx, img, img.width, img.height, config.width, config.height);
	} else if (wallpaper.startsWith("#")) {
		bgCtx.fillStyle = wallpaper;
		bgCtx.fillRect(0, 0, config.width, config.height);
	} else if (drawCssGradientBackground(bgCtx, wallpaper, config.width, config.height)) {
		// Shared with native export so preview colors and CSS stop positions survive export.
	} else {
		bgCtx.fillStyle = wallpaper;
		bgCtx.fillRect(0, 0, config.width, config.height);
	}

	const blurredCanvas =
		config.backgroundBlur > 0 ? createPreblurredBackgroundCanvas(bgCanvas, config) : null;
	return blurredCanvas ?? bgCanvas;
}

function createPreblurredBackgroundCanvas(
	sourceCanvas: HTMLCanvasElement,
	config: BackgroundSize,
): HTMLCanvasElement | null {
	const blurredCanvas = document.createElement("canvas");
	blurredCanvas.width = sourceCanvas.width;
	blurredCanvas.height = sourceCanvas.height;
	const blurredCtx = configureHighQuality2DContext(blurredCanvas.getContext("2d"));
	if (!blurredCtx) {
		return null;
	}

	const sceneEffects = getSceneEffectMetrics({
		viewportWidth: config.width,
		backgroundBlur: config.backgroundBlur,
		shadowIntensity: 0,
	});
	drawBlurredBackground(blurredCtx, sourceCanvas, sceneEffects.backgroundBlurPx);

	return blurredCanvas;
}

async function resolveWallpaperImageUrl(wallpaper: string): Promise<string> {
	if (
		wallpaper.startsWith("file://") ||
		wallpaper.startsWith("data:") ||
		wallpaper.startsWith("blob:") ||
		wallpaper.startsWith("http")
	) {
		return wallpaper;
	}

	const resolved = await getAssetPath(wallpaper.replace(/^\/+/, ""));
	if (resolved.startsWith("/") && window.location.protocol.startsWith("http")) {
		return `${window.location.origin}${resolved}`;
	}

	return resolved;
}

export async function resolveWallpaperForExport(wallpaper: string): Promise<string> {
	if (!wallpaper) {
		return wallpaper;
	}

	if (isVideoWallpaperSource(wallpaper)) {
		return getExportableVideoUrl(wallpaper);
	}

	if (
		wallpaper.startsWith("#") ||
		wallpaper.startsWith("linear-gradient") ||
		wallpaper.startsWith("radial-gradient")
	) {
		return wallpaper;
	}

	const looksLikeAbsoluteFilePath =
		wallpaper.startsWith("/") &&
		!wallpaper.startsWith("//") &&
		!wallpaper.startsWith("/wallpapers/") &&
		!wallpaper.startsWith("/app-icons/");

	const wallpaperAsset = looksLikeAbsoluteFilePath ? `file://${encodeURI(wallpaper)}` : wallpaper;
	return getRenderableAssetUrl(wallpaperAsset);
}
