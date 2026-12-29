type ElectronSettingsApi = Pick<
	Window["electronAPI"],
	"getAppSetting" | "getAppSettingWithStatus" | "setAppSetting"
>;

function getElectronSettingsApi(): ElectronSettingsApi | null {
	const api = (globalThis as typeof globalThis & { electronAPI?: ElectronSettingsApi })
		.electronAPI;
	if (
		!api ||
		typeof api.getAppSetting !== "function" ||
		typeof api.setAppSetting !== "function"
	) {
		return null;
	}

	return api;
}

export function hasElectronAppSettings(): boolean {
	return getElectronSettingsApi() !== null;
}

export function loadAppSetting<T>(key: string): T | null {
	try {
		return (getElectronSettingsApi()?.getAppSetting(key) as T | undefined) ?? null;
	} catch {
		return null;
	}
}

type SettingSnapshot = { found: boolean; value: unknown };
export function readAppSetting(key: string): SettingSnapshot | undefined {
	const api = getElectronSettingsApi();
	if (!api) return;
	try {
		if (api.getAppSettingWithStatus) {
			const result = api.getAppSettingWithStatus(key);
			return result.success ? { found: result.found, value: result.value } : undefined;
		}
		const value = api.getAppSetting(key);
		return { found: value != null, value: value ?? null };
	} catch {
		return undefined;
	}
}

export function saveAppSetting(key: string, value: unknown, expected?: SettingSnapshot): boolean {
	const api = getElectronSettingsApi();
	if (!api) {
		return false;
	}

	try {
		return expected ? api.setAppSetting(key, value, expected) : api.setAppSetting(key, value);
	} catch {
		return false;
	}
}
