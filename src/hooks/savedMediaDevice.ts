export type SavedMediaDeviceKind = "videoinput" | "audioinput";

export interface SavedMediaDevice {
	deviceId?: string;
	label?: string;
}

export interface ResolvedMediaDevice {
	deviceId?: string;
	/** True when the saved selection no longer matches and has to be rewritten. */
	changed: boolean;
}

/**
 * Device IDs are hashed per origin and per session, so a saved ID can stop
 * matching the camera or microphone it was saved for. The stored label
 * identifies the same device again; an unknown device falls back to the system
 * default instead of failing the `deviceId` constraint.
 */
export function resolveSavedMediaDevice(
	saved: SavedMediaDevice,
	devices: MediaDeviceInfo[],
): ResolvedMediaDevice {
	if (!saved.deviceId || saved.deviceId === "default") return { changed: false };
	if (devices.some((device) => device.deviceId === saved.deviceId)) {
		return { deviceId: saved.deviceId, changed: false };
	}
	// Without permission the list is empty or anonymous, which proves nothing
	// about the saved device. Keep the selection and let the caller retry.
	if (!devices.length || devices.some((device) => !device.deviceId)) {
		return { deviceId: saved.deviceId, changed: false };
	}
	if (saved.label) {
		const matches = devices.filter((device) => device.label === saved.label);
		if (matches.length === 1) return { deviceId: matches[0].deviceId, changed: true };
	}
	return { changed: true };
}

export async function listMediaDevices(kind: SavedMediaDeviceKind): Promise<MediaDeviceInfo[]> {
	try {
		const devices = await navigator.mediaDevices?.enumerateDevices?.();
		return devices?.filter((device) => device.kind === kind) ?? [];
	} catch {
		// An unreadable device list must not discard the saved selection.
		return [];
	}
}

export async function readMediaDeviceLabel(
	kind: SavedMediaDeviceKind,
	deviceId: string | undefined,
): Promise<string | undefined> {
	if (!deviceId || deviceId === "default") return undefined;
	const devices = await listMediaDevices(kind);
	return devices.find((device) => device.deviceId === deviceId)?.label || undefined;
}
