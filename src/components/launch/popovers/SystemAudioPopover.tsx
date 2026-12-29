import { AudioLevelMeter } from "@/components/ui/audio-level-meter";
import { SpeakerHighIcon, SpeakerXIcon } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import { type AudioOutputDevice, useAudioOutputDevices } from "@/hooks/audioOutputDevices";
import { useAudioOutputLevels } from "@/hooks/useAudioOutputLevels";
import { DropdownItem } from "./PopoverScaffold";

export function getSystemAudioLevel(levels: Record<string, number>, deviceId: string) {
	return levels[deviceId];
}

// Output rows share the current HUD audio menu with microphone inputs.
export function SystemAudioPopover({
	systemAudioEnabled,
	preferredDeviceId,
	preferredDeviceName,
	onSelectDevice,
}: {
	systemAudioEnabled: boolean;
	preferredDeviceId?: string;
	preferredDeviceName?: string;
	onSelectDevice: (device: AudioOutputDevice) => void;
}) {
	const t = useScopedT("launch");
	const { devices, selectedDeviceId, isLoading } = useAudioOutputDevices(
		true,
		preferredDeviceId,
		preferredDeviceName,
	);
	const levels = useAudioOutputLevels({
		enabled: devices.length > 0,
		deviceIds: devices.map((device) => device.deviceId),
	});
	return (
		<>
			{!systemAudioEnabled && (
				<div className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{t("recording.selectAudioOutputToEnable", "Select an output to enable")}
				</div>
			)}
			{devices.map((device) => {
				const label =
					device.deviceId !== "default"
						? device.label
						: device.label
							? t("recording.defaultAudioOutputNamed", "Default – {{name}}", {
									name: device.label,
								})
							: t("recording.defaultAudioOutput", "Default output");
				return (
					<DropdownItem
						key={device.deviceId}
						icon={
							selectedDeviceId === device.deviceId ? (
								<SpeakerHighIcon size={16} />
							) : (
								<SpeakerXIcon size={16} />
							)
						}
						selected={selectedDeviceId === device.deviceId}
						onClick={() => {
							onSelectDevice(device);
						}}
						trailing={
							getSystemAudioLevel(levels, device.deviceId) !== undefined && (
								<AudioLevelMeter
									label={label}
									level={levels[device.deviceId]}
									className="w-16 shrink-0"
								/>
							)
						}
					>
						{label}
					</DropdownItem>
				);
			})}
			{!isLoading && devices.length === 0 && (
				<div className="text-center text-xs text-[var(--launch-text-muted)] py-4">
					{t("recording.noAudioOutputsFound", "No audio outputs found")}
				</div>
			)}
		</>
	);
}
