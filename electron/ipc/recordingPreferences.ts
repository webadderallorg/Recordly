import {
	DEFAULT_WEBCAM_BACKGROUND_BLUR,
	normalizeWebcamBackgroundBlurSettings,
	type WebcamBackgroundBlurSettings,
} from "../../src/lib/webcamBackgroundBlur";

export interface RecordingPreferences {
	microphoneEnabled: boolean;
	microphoneDeviceId?: string;
	systemAudioEnabled: boolean;
	webcamBackgroundBlur: WebcamBackgroundBlurSettings;
	webcamEnabled: boolean;
	webcamDeviceId?: string;
	floatingWebcamPreviewVisible: boolean;
}

export function normalizeRecordingPreferences(value: unknown): RecordingPreferences {
	const candidate = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	return {
		microphoneEnabled: candidate.microphoneEnabled === true,
		webcamEnabled: candidate.webcamEnabled === true,
		webcamDeviceId:
			typeof candidate.webcamDeviceId === "string" ? candidate.webcamDeviceId : undefined,
		floatingWebcamPreviewVisible: candidate.floatingWebcamPreviewVisible !== false,
		microphoneDeviceId:
			typeof candidate.microphoneDeviceId === "string"
				? candidate.microphoneDeviceId
				: undefined,
		systemAudioEnabled: candidate.systemAudioEnabled === true,
		webcamBackgroundBlur: normalizeWebcamBackgroundBlurSettings(
			candidate.webcamBackgroundBlur ?? DEFAULT_WEBCAM_BACKGROUND_BLUR,
		),
	};
}
