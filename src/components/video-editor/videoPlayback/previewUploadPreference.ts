import { loadAppSetting, saveAppSetting } from "@/lib/appSettings";

const key = "recordly.preview.experimentalWebGL2Upload";
// Electron's setting bridge uses synchronous IPC. Read at most once per editor
// window, never per source switch, renderer retry or frame.
let enabled: boolean | undefined;

export function getPreviewUploadPreference(): boolean {
	enabled ??= loadAppSetting<boolean>(key) === true;
	return enabled;
}

export function setPreviewUploadPreference(value: boolean): boolean {
	if (!saveAppSetting(key, value)) return false;
	enabled = value;
	return true;
}
