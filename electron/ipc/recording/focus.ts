import { createRecordingFocusController } from "../../recordingFocus";
import { hideRecordingFocus, showRecordingFocus } from "../../windows";
import { resolveLinuxWindowBounds, resolveMacWindowBounds } from "../cursor/bounds";
import { getSourceArea } from "../sourceArea";
import { isCursorCaptureActive, selectedWindowBounds, windowsWindowCaptureSize } from "../state";
import { getScreen } from "../utils";
import { convertPhysicalBoundsToDip } from "../windowsCaptureSelection";
import { resolveWindowsWindowBounds } from "../windowsWindowControl";
import { getDisplayBoundsForSource } from "./ffmpeg";

export const recordingFocus = createRecordingFocusController({
	async resolve(source) {
		const area = getSourceArea(source);
		if (area) return area;
		if (source.id?.startsWith("window:")) {
			if (process.platform === "win32") {
				const capture = windowsWindowCaptureSize;
				if (capture?.sourceId === source.id && capture.physicalOrigin) {
					const { width, height, physicalOrigin } = capture;
					return convertPhysicalBoundsToDip(
						{ ...physicalOrigin, width, height },
						(point) => getScreen().screenToDipPoint(point),
					);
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
	show: (bounds) => showRecordingFocus(bounds),
	hide: () => hideRecordingFocus(),
});
