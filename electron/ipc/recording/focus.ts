import {
	parseRecordingDisplayDimming,
	RECORDING_DISPLAY_DIMMING_KEY,
} from "../../../src/lib/recordingDisplayDimming";
import { readAppSetting } from "../../appSettingsStore";
import { createRecordingFocusController, DIM_OUTSIDE_RECORDING_KEY } from "../../recordingFocus";
import { hideRecordingFocus, showRecordingFocus } from "../../windows";
import { resolveLinuxWindowBounds, resolveMacWindowBounds } from "../cursor/bounds";
import { getSourceArea } from "../sourceArea";
import { isCursorCaptureActive, selectedWindowBounds, windowsWindowCaptureSize } from "../state";
import { getScreen } from "../utils";
import { resolveWindowsWindowBounds } from "../windowsWindowControl";
import { getDisplayBoundsForSource } from "./ffmpeg";

export const recordingFocus = createRecordingFocusController({
	enabled: () => readAppSetting(DIM_OUTSIDE_RECORDING_KEY) !== false,
	readOtherDisplayIntensity() {
		const { enabled, intensity } = parseRecordingDisplayDimming(
			readAppSetting(RECORDING_DISPLAY_DIMMING_KEY),
		);
		return enabled ? intensity : 0;
	},
	async resolve(source) {
		const area = getSourceArea(source);
		if (area) return area;
		if (source.id?.startsWith("window:")) {
			if (process.platform === "win32") {
				const capture = windowsWindowCaptureSize;
				if (capture?.sourceId === source.id && capture.physicalOrigin) {
					const { width, height, physicalOrigin } = capture;
					return getScreen().screenToDipRect(null, { ...physicalOrigin, width, height });
				}
				return resolveWindowsWindowBounds(source);
			}
			if (isCursorCaptureActive && selectedWindowBounds) return selectedWindowBounds;
			if (process.platform === "darwin") return resolveMacWindowBounds(source);
			if (process.platform === "linux") return resolveLinuxWindowBounds(source);
			return null;
		}
		// A portal target is unknown until the system chooser opens; never dim blindly.
		if (!source.id?.startsWith("screen:") || source.id === "screen:linux-portal") return null;
		return getDisplayBoundsForSource(source);
	},
	show: (bounds, intensity) => showRecordingFocus(bounds, intensity),
	hide: () => hideRecordingFocus(),
});
