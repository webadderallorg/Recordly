// Keep the preview scoped to this beta until the physical-device and install checks pass.
const previewVersion = "2.1.0-beta.1";
const minimumMacOSMajor = 14;

export function isIOSCaptureEnabled(
	platform: string,
	packaged: boolean,
	environment: Readonly<Record<string, string | undefined>>,
	appVersion: string,
	systemVersion: string,
): boolean {
	const supportedMac =
		platform === "darwin" && Number(systemVersion.split(".")[0]) >= minimumMacOSMajor;
	const optedIn = packaged
		? appVersion === previewVersion
		: environment.RECORDLY_ENABLE_IOS_CAPTURE === "1";
	return supportedMac && optedIn;
}
