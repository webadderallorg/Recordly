import { describe, expect, it } from "vitest";
import {
	type AudioOutputDevice,
	enrichNativeAudioOutputLabels,
	getDefaultAudioOutputLabel,
	getRecordableAudioOutputs,
	isLatestAudioOutputDeviceRequest,
	resolveAudioOutputDeviceSelection,
} from "./audioOutputDevices";

const devices: AudioOutputDevice[] = [
	{ deviceId: "default", label: "系统默认设备", groupId: "default" },
	{ deviceId: "speakers-1", label: "扬声器 (Realtek)", groupId: "group-1" },
	{ deviceId: "headphones-1", label: "耳机 (USB Audio)", groupId: "group-2" },
];

describe("resolveAudioOutputDeviceSelection", () => {
	it("keeps a preferred output device when it is still present", () => {
		expect(
			resolveAudioOutputDeviceSelection(devices, "headphones-1", "耳机 (USB Audio)"),
		).toEqual({ deviceId: "headphones-1", label: "耳机 (USB Audio)" });
	});

	it("falls back to the matching label when a browser device id changed", () => {
		const currentDevices = [
			{ deviceId: "new-headphones-id", label: "耳机 (USB Audio)", groupId: "group-2" },
			devices[0],
		];

		expect(
			resolveAudioOutputDeviceSelection(currentDevices, "headphones-1", "耳机 (USB Audio)"),
		).toEqual({ deviceId: "new-headphones-id", label: "耳机 (USB Audio)" });
	});

	it("preserves a missing preference without marking another output selected", () => {
		const missing = resolveAudioOutputDeviceSelection(devices, "missing", "已拔出设备");
		expect(missing).toEqual({ deviceId: "missing", label: "已拔出设备" });
		expect(devices.some((device) => device.deviceId === missing.deviceId)).toBe(false);
	});
	it("uses the default for unspecified and explicitly default routes", () => {
		expect(resolveAudioOutputDeviceSelection(devices).deviceId).toBe("default");
		expect(
			resolveAudioOutputDeviceSelection(devices, "default", "耳机 (USB Audio)").deviceId,
		).toBe("default");
	});
	it("returns the first output when the platform does not expose a default entry", () => {
		const physicalOnly = devices.slice(1);
		expect(resolveAudioOutputDeviceSelection(physicalOnly, undefined, undefined)).toEqual({
			deviceId: "speakers-1",
			label: "扬声器 (Realtek)",
		});
	});

	it("returns the default selection when no outputs are exposed", () => {
		expect(resolveAudioOutputDeviceSelection([])).toEqual({
			deviceId: "default",
			label: "",
		});
	});
});

describe("audio output device request ordering", () => {
	it("only accepts the latest request result", () => {
		expect(isLatestAudioOutputDeviceRequest(1, 2)).toBe(false);
		expect(isLatestAudioOutputDeviceRequest(2, 2)).toBe(true);
	});
});

describe("enrichNativeAudioOutputLabels", () => {
	it("does not guess the suffix for duplicate endpoint names or conflicting browser labels", () => {
		const devices = [
			{ deviceId: "one", label: "Headset" },
			{ deviceId: "two", label: "Headset" },
		];
		const browser = [
			{ deviceId: "a", label: "Headset (0123:0011)", groupId: "" },
			{ deviceId: "b", label: "Headset (0123:0022)", groupId: "" },
		];
		expect(enrichNativeAudioOutputLabels(devices, browser)).toEqual(devices);
		expect(enrichNativeAudioOutputLabels(devices, [browser[0]])).toEqual(devices);
		expect(enrichNativeAudioOutputLabels([devices[0]], browser)).toEqual([devices[0]]);
	});

	it("treats identical browser role aliases as one label", () => {
		const device = { deviceId: "one", label: "Headset" };
		const browser = [
			{ deviceId: "a", label: "Headset (0123:0011)", groupId: "" },
			{ deviceId: "default", label: "Default - Headset (0123:0011)", groupId: "" },
		];
		expect(enrichNativeAudioOutputLabels([device], browser)[0].label).toBe(
			"Headset (0123:0011)",
		);
	});

	it("uses the browser label with the USB vendor and product ID", () => {
		const nativeDevices = [{ deviceId: "native-yeti", label: "扬声器 (Yeti Nano)" }];
		const browserDevices = [
			{
				deviceId: "browser-yeti",
				label: "扬声器 (Yeti Nano) (046d:0acf)",
				groupId: "",
			},
		];

		expect(enrichNativeAudioOutputLabels(nativeDevices, browserDevices)).toEqual([
			{ deviceId: "native-yeti", label: "扬声器 (Yeti Nano) (046d:0acf)" },
		]);
	});

	it("keeps the native label when no matching USB label is available", () => {
		const nativeDevices = [{ deviceId: "native-realtek", label: "扬声器 (Realtek(R) Audio)" }];
		const browserDevices = [
			{
				deviceId: "browser-other",
				label: "扬声器 (Yeti Nano) (046d:0acf)",
				groupId: "",
			},
			{
				deviceId: "browser-realtek",
				label: "扬声器 (Realtek(R) Audio)",
				groupId: "",
			},
		];

		expect(enrichNativeAudioOutputLabels(nativeDevices, browserDevices)).toEqual([
			{ deviceId: "native-realtek", label: "扬声器 (Realtek(R) Audio)" },
		]);
	});

	it("does not confuse similarly named output devices", () => {
		const nativeDevices = [{ deviceId: "native-yeti", label: "扬声器 (Yeti Nano)" }];
		const browserDevices = [
			{
				deviceId: "browser-yeti-pro",
				label: "扬声器 (Yeti Nano Pro) (046d:0ad0)",
				groupId: "",
			},
		];

		expect(enrichNativeAudioOutputLabels(nativeDevices, browserDevices)).toEqual([
			{ deviceId: "native-yeti", label: "扬声器 (Yeti Nano)" },
		]);
	});
});

describe("getDefaultAudioOutputLabel", () => {
	it("returns the device name without a hardcoded role prefix", () => {
		const browserDevices = [
			{
				deviceId: "default",
				label: "Default - 扬声器 (Yeti Nano) (046D:0ACF)",
				groupId: "",
			},
		];

		expect(getDefaultAudioOutputLabel(browserDevices)).toBe("扬声器 (Yeti Nano) (046d:0acf)");
	});

	it("leaves the name empty when the browser exposes no default output", () => {
		expect(
			getDefaultAudioOutputLabel([
				{ deviceId: "speaker-1", label: "扬声器 (Yeti Nano)", groupId: "" },
			]),
		).toBe("");
	});

	it("does not treat the blank-label placeholder as a real default name", () => {
		expect(
			getDefaultAudioOutputLabel([
				{ deviceId: "default", label: "Output default", groupId: "" },
			]),
		).toBe("");
	});
});

describe("recordable Windows outputs", () => {
	const browser = [{ deviceId: "browser", label: "Headset (0BDA:4014)", groupId: "" }];

	it("never offers a browser-only ID when the helper is missing or incompatible", () => {
		expect(getRecordableAudioOutputs([], browser)).toEqual([]);
	});

	it("preserves the native fallback name separately from the USB display label", () => {
		const outputs = getRecordableAudioOutputs([{ deviceId: "new", label: "Headset" }], browser);
		expect(outputs[1]).toMatchObject({
			nativeLabel: "Headset",
			label: "Headset (0bda:4014)",
		});
		expect(resolveAudioOutputDeviceSelection(outputs, "old", "Headset").deviceId).toBe("new");
	});

	it("does not guess between ambiguous friendly names", () => {
		const outputs = getRecordableAudioOutputs(
			[
				{ deviceId: "left", label: "Headset" },
				{ deviceId: "right", label: "Headset" },
			],
			browser,
		);
		expect(resolveAudioOutputDeviceSelection(outputs, "old", "Headset").deviceId).toBe("old");
	});
});

it("prefers exact output names, then only an unambiguous normalized name", () => {
	const outputs = getRecordableAudioOutputs(
		[
			{ deviceId: "one", label: "A B" },
			{ deviceId: "two", label: "A-B" },
			{ deviceId: "three", label: "耳机 USB" },
		],
		[],
	);
	expect(resolveAudioOutputDeviceSelection(outputs, "old", "A-B").deviceId).toBe("two");
	expect(resolveAudioOutputDeviceSelection(outputs, "old", "A_B").deviceId).toBe("old");
	expect(resolveAudioOutputDeviceSelection(outputs, "old", "耳机-usb").deviceId).toBe("three");
	expect(resolveAudioOutputDeviceSelection(outputs, "old", "音箱-usb").deviceId).toBe("old");
});
