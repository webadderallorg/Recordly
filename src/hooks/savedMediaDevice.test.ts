import { afterEach, expect, it, vi } from "vitest";
import {
	listMediaDevices,
	readMediaDeviceLabel,
	resolveSavedMediaDevice,
} from "./savedMediaDevice";

function device(deviceId: string, label: string, kind: MediaDeviceKind = "videoinput") {
	return { deviceId, label, kind, groupId: `${deviceId}-group` } as MediaDeviceInfo;
}

afterEach(() => vi.unstubAllGlobals());

it("keeps a saved device that the browser still reports", () => {
	const devices = [device("current-id", "USB Camera Pro"), device("other-id", "Other camera")];
	expect(
		resolveSavedMediaDevice({ deviceId: "current-id", label: "Stale label" }, devices),
	).toEqual({ deviceId: "current-id", changed: false });
});

it("rematches a renamed device ID by label", () => {
	const devices = [device("rotated-id", "USB Camera Pro"), device("other-id", "Other camera")];
	expect(
		resolveSavedMediaDevice({ deviceId: "saved-id", label: "USB Camera Pro" }, devices),
	).toEqual({ deviceId: "rotated-id", changed: true });
});

it("falls back to the default device when the saved camera is gone", () => {
	const devices = [device("other-id", "Other camera")];
	expect(
		resolveSavedMediaDevice({ deviceId: "saved-id", label: "Unplugged camera" }, devices),
	).toEqual({ changed: true });
});

it("uses the default device without discarding a selection saved without a label", () => {
	const devices = [device("other-id", "Other camera")];
	expect(resolveSavedMediaDevice({ deviceId: "legacy-id" }, devices)).toEqual({
		changed: false,
	});
});

it("falls back to the default device when a label matches more than one device", () => {
	const devices = [device("first-id", "USB Camera"), device("second-id", "USB Camera")];
	expect(resolveSavedMediaDevice({ deviceId: "saved-id", label: "USB Camera" }, devices)).toEqual(
		{
			changed: true,
		},
	);
});

it.each([
	[[] as MediaDeviceInfo[]],
	[[device("", "")]],
])("keeps the saved device while the device list is unreadable", (devices) => {
	expect(resolveSavedMediaDevice({ deviceId: "saved-id", label: "Camera" }, devices)).toEqual({
		deviceId: "saved-id",
		changed: false,
	});
});

it.each([undefined, "default"])("treats %s as the system default", (deviceId) => {
	expect(resolveSavedMediaDevice({ deviceId }, [device("current-id", "Camera")])).toEqual({
		changed: false,
	});
});

it("reads the label of the selected device", async () => {
	const enumerateDevices = vi
		.fn()
		.mockResolvedValue([
			device("microphone-id", "Headset", "audioinput"),
			device("camera-id", "USB Camera Pro"),
		]);
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
	await expect(readMediaDeviceLabel("videoinput", "camera-id")).resolves.toBe("USB Camera Pro");
	await expect(readMediaDeviceLabel("audioinput", "camera-id")).resolves.toBeUndefined();
	await expect(readMediaDeviceLabel("videoinput", "default")).resolves.toBeUndefined();
	expect(enumerateDevices).toHaveBeenCalledTimes(2);
});

it("reports no devices when the list cannot be read", async () => {
	const enumerateDevices = vi.fn().mockRejectedValue(new Error("Device list unavailable"));
	vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices } });
	await expect(listMediaDevices("videoinput")).resolves.toEqual([]);
	vi.stubGlobal("navigator", {});
	await expect(listMediaDevices("videoinput")).resolves.toEqual([]);
});
