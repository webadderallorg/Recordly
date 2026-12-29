import { useEffect, useState } from "react";

export interface AudioOutputDevice {
	deviceId: string;
	label: string;
	groupId: string;
	nativeLabel?: string;
}

export interface AudioOutputDeviceSelection {
	deviceId: string;
	label: string;
}

export interface NativeAudioOutputDevice {
	deviceId: string;
	label: string;
}

export function isLatestAudioOutputDeviceRequest(
	requestId: number,
	latestRequestId: number,
): boolean {
	return requestId === latestRequestId;
}

const DEFAULT_OUTPUT_DEVICE: AudioOutputDevice = {
	deviceId: "default",
	label: "",
	groupId: "",
};

// Match the output helper's ASCII case and punctuation folding while preserving
// non-ASCII characters in localized device names.
function normalizedOutputName(label: string) {
	return label
		.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
		.replace(/[^a-z0-9\u0080-\uffff]+/g, " ")
		.replace(/^ | $/g, "");
}

export function resolveAudioOutputDeviceSelection(
	devices: AudioOutputDevice[],
	preferredDeviceId?: string,
	preferredLabel?: string,
): AudioOutputDeviceSelection {
	if (preferredDeviceId) {
		const exactMatch = devices.find((device) => device.deviceId === preferredDeviceId);
		if (exactMatch) {
			return { deviceId: exactMatch.deviceId, label: exactMatch.label };
		}
	}

	if (preferredLabel) {
		const candidates = devices.filter((device) => device.deviceId !== "default");
		let matches = candidates.filter(
			(device) => (device.nativeLabel ?? device.label) === preferredLabel,
		);
		if (!matches.length) {
			const key = normalizedOutputName(preferredLabel);
			if (key)
				matches = candidates.filter(
					(device) => normalizedOutputName(device.nativeLabel ?? device.label) === key,
				);
		}
		const labelMatch = matches[0];
		if (matches.length === 1 && labelMatch) {
			return { deviceId: labelMatch.deviceId, label: labelMatch.label };
		}
	}

	const defaultDevice = devices.find((device) => device.deviceId === "default");
	if (defaultDevice) {
		return { deviceId: defaultDevice.deviceId, label: defaultDevice.label };
	}

	const firstDevice = devices[0];
	return firstDevice
		? { deviceId: firstDevice.deviceId, label: firstDevice.label }
		: { deviceId: DEFAULT_OUTPUT_DEVICE.deviceId, label: DEFAULT_OUTPUT_DEVICE.label };
}

function mapAudioOutputDevices(mediaDevices: MediaDeviceInfo[]): AudioOutputDevice[] {
	return mediaDevices
		.filter((device) => device.kind === "audiooutput")
		.map((device) => ({
			deviceId: device.deviceId,
			label: device.label,
			groupId: device.groupId,
		}));
}

const AUDIO_OUTPUT_ROLE_PREFIX = /^(?:default|communications)\s*-\s*/i;
const AUDIO_OUTPUT_USB_ID_SUFFIX = /\s+\(([0-9a-f]{4}):([0-9a-f]{4})\)$/i;

function normalizeBrowserAudioOutputLabel(label: string): string | null {
	const withoutRolePrefix = label.trim().replace(AUDIO_OUTPUT_ROLE_PREFIX, "");
	const usbIdMatch = withoutRolePrefix.match(AUDIO_OUTPUT_USB_ID_SUFFIX);
	if (!usbIdMatch || usbIdMatch.index === undefined) {
		return null;
	}

	const baseLabel = withoutRolePrefix.slice(0, usbIdMatch.index).trim();
	return `${baseLabel} (${usbIdMatch[1].toLowerCase()}:${usbIdMatch[2].toLowerCase()})`;
}

export function getDefaultAudioOutputLabel(browserDevices: AudioOutputDevice[]): string {
	const browserDefaultDevice = browserDevices.find(
		(device) => device.deviceId === "default" || /^default\s*-\s*/i.test(device.label),
	);
	if (!browserDefaultDevice) {
		return DEFAULT_OUTPUT_DEVICE.label;
	}

	const rawLabel = browserDefaultDevice.label.trim();
	if (!rawLabel || /^output\s+default$/i.test(rawLabel)) {
		return DEFAULT_OUTPUT_DEVICE.label;
	}

	const normalizedLabel =
		normalizeBrowserAudioOutputLabel(browserDefaultDevice.label) ??
		browserDefaultDevice.label.trim().replace(AUDIO_OUTPUT_ROLE_PREFIX, "").trim();
	return normalizedLabel;
}

export function enrichNativeAudioOutputLabels(
	nativeDevices: NativeAudioOutputDevice[],
	browserDevices: AudioOutputDevice[],
): NativeAudioOutputDevice[] {
	// Chromium may expose the same endpoint both by ID and as a role alias.
	// Only display a USB suffix when both the native name and suffix are unique.
	const labelsByName = new Map<string, Set<string>>();
	for (const device of browserDevices) {
		const label = normalizeBrowserAudioOutputLabel(device.label);
		if (!label) continue;
		const name = label.slice(0, label.lastIndexOf(" (")).trim();
		const labels = labelsByName.get(name) ?? new Set<string>();
		labels.add(label);
		labelsByName.set(name, labels);
	}
	const counts = new Map<string, number>();
	for (const device of nativeDevices) {
		const name = device.label.trim();
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	return nativeDevices.map((device) => {
		const name = device.label.trim();
		const labels = labelsByName.get(name);
		if (counts.get(name) !== 1 || labels?.size !== 1) return device;
		return { ...device, label: [...labels][0] };
	});
}

export function getRecordableAudioOutputs(
	devices: NativeAudioOutputDevice[],
	browserDevices: AudioOutputDevice[],
): AudioOutputDevice[] {
	// Chromium IDs cannot be opened by WASAPI. Use browser data only for display.
	if (!devices.length) return [];
	const outputs = enrichNativeAudioOutputLabels(devices, browserDevices).map((device, index) => ({
		deviceId: device.deviceId,
		label: device.label,
		nativeLabel: devices[index].label,
		groupId: "",
	}));
	return [
		{ ...DEFAULT_OUTPUT_DEVICE, label: getDefaultAudioOutputLabel(browserDevices) },
		...outputs,
	];
}

export function useAudioOutputDevices(
	enabled: boolean = true,
	preferredDeviceId?: string,
	preferredLabel?: string,
) {
	const [devices, setDevices] = useState<AudioOutputDevice[]>([]);
	const [selectedDeviceId, setSelectedDeviceId] = useState("default");
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!enabled) {
			return;
		}

		let mounted = true;
		let latestRequestId = 0;
		const loadDevices = async () => {
			const requestId = ++latestRequestId;
			try {
				setIsLoading(true);
				setError(null);
				const browserOutputs = mapAudioOutputDevices(
					(await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [],
				);
				const nativeOutputs = await window.electronAPI?.getNativeAudioOutputDevices?.();
				const outputs = getRecordableAudioOutputs(nativeOutputs ?? [], browserOutputs);

				if (!mounted || !isLatestAudioOutputDeviceRequest(requestId, latestRequestId)) {
					return;
				}

				setDevices(outputs);
				setSelectedDeviceId((currentDeviceId) => {
					const selection = resolveAudioOutputDeviceSelection(
						outputs,
						preferredDeviceId ?? currentDeviceId,
						preferredLabel,
					);
					return selection.deviceId;
				});
				setIsLoading(false);
			} catch (loadError) {
				if (!mounted || !isLatestAudioOutputDeviceRequest(requestId, latestRequestId)) {
					return;
				}
				const message =
					loadError instanceof Error
						? loadError.message
						: "Failed to enumerate audio output devices";
				setDevices([]);
				setError(message);
				setIsLoading(false);
				console.error("Error loading audio output devices:", loadError);
			}
		};

		void loadDevices();
		const handleDeviceChange = () => {
			void loadDevices();
		};
		navigator.mediaDevices?.addEventListener("devicechange", handleDeviceChange);

		return () => {
			mounted = false;
			latestRequestId += 1;
			navigator.mediaDevices?.removeEventListener("devicechange", handleDeviceChange);
		};
	}, [enabled, preferredDeviceId, preferredLabel]);

	const selectedDevice = resolveAudioOutputDeviceSelection(
		devices,
		selectedDeviceId,
		preferredLabel,
	);

	return {
		devices,
		selectedDeviceId: selectedDevice.deviceId,
		selectedDevice,
		setSelectedDeviceId,
		isLoading,
		error,
	};
}
