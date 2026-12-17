type ElectronSettingsApi = Pick<Window["electronAPI"], "getAppSetting" | "setAppSetting">;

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
	return readAppSetting<T>(key) ?? null;
}

// A missing key is null. An unavailable settings bridge is undefined.
export function readAppSetting<T>(key: string): T | null | undefined {
	const api = getElectronSettingsApi();
	if (!api) {
		return undefined;
	}

	try {
		const value = api.getAppSetting(key);
		return value === undefined ? null : (value as T | null);
	} catch {
		return undefined;
	}
}

export function saveAppSetting(key: string, value: unknown): boolean {
	const api = getElectronSettingsApi();
	if (!api) {
		return false;
	}

	try {
		return api.setAppSetting(key, value);
	} catch {
		return false;
	}
}
