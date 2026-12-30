import type { CaptureMetadata } from "../iosCapture";

export const iosCaptureMetadata: CaptureMetadata = {
	version: 1,
	sourceKind: "ios-device",
	mode: "passthrough",
	format: {
		codedWidth: 100,
		codedHeight: 200,
		displayWidth: 200,
		displayHeight: 100,
		codec: "h264",
		colorPrimaries: null,
		transferFunction: null,
		ycbcrMatrix: null,
		fullRange: null,
		transform: [0, 1, -1, 0, 200, 0],
		observedFrameRate: 30,
		fingerprint: "fixture",
	},
	deviceAudioRecorded: false,
	narrationRecorded: false,
	stopReason: "user-stop",
	interrupted: false,
};
