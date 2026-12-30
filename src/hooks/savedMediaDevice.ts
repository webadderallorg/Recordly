export type SavedMediaDeviceKind = "videoinput" | "audioinput";

export interface SavedMediaDevice {
	deviceId?: string;
	label?: string;
}

/**
 * Device IDs are hashed per origin and per session, so a saved ID can stop
 * matching the camera or microphone it was saved for. The stored label
 * identifies the same device again; a device this session cannot identify uses
 * the system default rather than failing the `deviceId` constraint.
 *
 * This only chooses what to open now. The saved selection is never rewritten
 * from here, because an absent device cannot be told apart from one that is
 * unplugged for this session alone.
 */
export function resolveSavedMediaDevice(
	saved: SavedMediaDevice,
	devices: MediaDeviceInfo[],
): string | undefined {
	if (!saved.deviceId || saved.deviceId === "default") return undefined;
	if (devices.some((device) => device.deviceId === saved.deviceId)) return saved.deviceId;
	// Without permission the list is empty or anonymous, which proves nothing
	// about the saved device. Keep the selection and let the caller retry.
	if (!devices.length || devices.some((device) => !device.deviceId)) return saved.deviceId;
	// One device answering to the saved label is the same device under a new ID.
	// Several are ambiguous, and none means it is not here for this session.
	const matches = saved.label ? devices.filter((device) => device.label === saved.label) : [];
	return matches.length === 1 ? matches[0].deviceId : undefined;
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
