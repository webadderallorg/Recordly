import { BrowserWindow } from "electron";
import { usesPrimaryInstanceSession } from "../appPaths";
import { type AuthFlowStorageHooks, registerAuthStorageHandlers } from "../authStorage";
import type { RecordingEditorOptions } from "../recordingEditorNavigation";
import { cancelPendingEditorHide } from "../windows";
import { registerAnnouncementHandlers } from "./register/announcements";
import { registerAssetHandlers } from "./register/assets";
import { registerCaptionHandlers } from "./register/captions";
import { registerCapturePickerHandlers } from "./register/capturePicker";
import { registerClipboardHandlers } from "./register/clipboard";
import { registerCloudBillingHandlers } from "./register/cloudBilling";
import { registerCloudShareHandlers } from "./register/cloudShare";
import { registerDesktopLicenseHandlers } from "./register/desktopLicense";
import { registerExportHandlers } from "./register/export";
import { registerExportDiagnosticHandlers } from "./register/exportDiagnostics";
import { registerGifOptimizationHandlers } from "./register/gifOptimization";
import { registerPermissionHandlers } from "./register/permissions";
import { registerPreviewProxyHandlers } from "./register/previewProxy";
import { registerProjectHandlers } from "./register/project";
import { registerRecordingHandlers } from "./register/recording";
import { registerIOSCaptureHandlers } from "./register/iosCapture";
import { registerSettingsHandlers } from "./register/settings";
import { registerSourceHandlers } from "./register/sources";
import { registerVisionMaskHandlers } from "./register/visionMasks";
import {
	selectedSource,
	setNativeScreenRecordingActive,
	setWindowsCapturePaused,
	setWindowsCaptureProcess,
	setWindowsCaptureStopRequested,
	setWindowsCaptureTargetPath,
	setWindowsMicAudioPath,
	setWindowsNativeCaptureActive,
	setWindowsOrphanedMicAudioPath,
	setWindowsPendingVideoPath,
	setWindowsSystemAudioPath,
	windowsCaptureProcess,
} from "./state";

export { cleanupAllExportStreams } from "./export/exportStream";
export { cleanupNativeVideoExportSessions } from "./export/native-video";
export { killLinuxPortalCaptureProcess } from "./recording/linuxPortal";

/** Returns the currently selected source ID for setDisplayMediaRequestHandler */
export function getSelectedSourceId(): string | null {
	return (selectedSource?.id as string | null) ?? null;
}

export function killWindowsCaptureProcess() {
	if (windowsCaptureProcess) {
		try {
			windowsCaptureProcess.kill();
		} catch {
			/* ignore */
		}
		setWindowsCaptureProcess(null);
		setWindowsCaptureTargetPath(null);
		setWindowsNativeCaptureActive(false);
		setNativeScreenRecordingActive(false);
		setWindowsCaptureStopRequested(false);
		setWindowsCapturePaused(false);
		setWindowsSystemAudioPath(null);
		setWindowsMicAudioPath(null);
		setWindowsOrphanedMicAudioPath(null);
		setWindowsPendingVideoPath(null);
	}
}

export function registerIpcHandlers(
	createEditorWindow: () => void,
	createSourceSelectorWindow: () => BrowserWindow,
	recordingEditor: RecordingEditorOptions,
	getSourceSelectorWindow: () => BrowserWindow | null,
	onRecordingStateChange?: (recording: boolean, sourceName: string) => void,
	authFlowStorageHooks?: AuthFlowStorageHooks,
) {
	const { pickSourceList, openSavedRecording } = registerSourceHandlers({
		createEditorWindow,
		recordingEditor,
		createSourceSelectorWindow,
		getSourceSelectorWindow,
	});
	registerIOSCaptureHandlers({
		getMainWindow: recordingEditor.findEditor,
		getSourceSelectorWindow,
		openSavedRecording,
		onRecordingStateChange,
	});
	registerCapturePickerHandlers({ pickSourceList });
	registerRecordingHandlers(onRecordingStateChange);
	registerVisionMaskHandlers();
	registerPermissionHandlers();
	registerAuthStorageHandlers(authFlowStorageHooks, {
		canRecoverUnreadableStore: usesPrimaryInstanceSession,
	});
	registerClipboardHandlers();
	registerAnnouncementHandlers();
	registerAssetHandlers();
	registerExportHandlers();
	registerGifOptimizationHandlers();
	registerExportDiagnosticHandlers();
	registerCaptionHandlers(cancelPendingEditorHide);
	registerCloudShareHandlers();
	const verifyDesktopCheckout = registerDesktopLicenseHandlers();
	registerCloudBillingHandlers(verifyDesktopCheckout);
	registerPreviewProxyHandlers();
	registerProjectHandlers(cancelPendingEditorHide);
	registerSettingsHandlers();
}
