import type { CursorStyle, CursorTelemetryPoint } from "@/components/video-editor/types";
import {
	hasCursorStyleLoadFailure,
	preloadCursorAssets,
} from "@/components/video-editor/videoPlayback/cursorAssetRegistry";
import { reportRendererLayerOmitted, reportRendererLayerSubstituted } from "./rendererMedia";
import type { ExportDiagnosticCallbacks } from "./types";

type ExportCursorConfig = Pick<ExportDiagnosticCallbacks, "onDiagnostic"> & {
	showCursor?: boolean;
	cursorStyle?: CursorStyle;
	cursorTelemetry?: CursorTelemetryPoint[];
};

/**
 * Load cursor images for an export. Returns whether the cursor overlay can be drawn.
 * A cursor image that fails or times out never stops the export, but when the export
 * shows a cursor the user hears that it is missing or drawn with a stand-in.
 */
export async function prepareExportCursorAssets(config: ExportCursorConfig): Promise<boolean> {
	const cursorShown = config.showCursor !== false && (config.cursorTelemetry?.length ?? 0) > 0;
	try {
		await preloadCursorAssets();
	} catch (error) {
		console.warn(
			"[FrameRenderer] Native cursor assets are unavailable; continuing export without cursor overlay.",
			error,
		);
		if (cursorShown) reportRendererLayerOmitted("cursor", config.onDiagnostic);
		return false;
	}
	if (cursorShown && hasCursorStyleLoadFailure(config.cursorStyle ?? "tahoe"))
		reportRendererLayerSubstituted("cursor", config.onDiagnostic);
	return true;
}
