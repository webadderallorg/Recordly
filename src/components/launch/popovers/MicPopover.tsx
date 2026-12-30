import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
	MicrophoneIcon,
	MicrophoneSlashIcon,
	SpeakerHighIcon,
	SpeakerXIcon,
} from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import styles from "../LaunchWindow.module.css";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import type { DeviceOption } from "./launchPopoverTypes";
import { DropdownItem, HudPopover, MicDeviceRow } from "./PopoverScaffold";

const POPOVER_ID = "mic";

export function MicPopover({
	deviceAudio,
	disabled,
	systemAudioEnabled,
	onToggleSystemAudio,
	microphoneEnabled,
	onDisableMicrophone,
	devices,
	microphoneDeviceId,
	selectedDeviceId,
	onSelectDevice,
}: {
	deviceAudio?: "available" | "unknown" | "unavailable";
	disabled?: boolean;
	systemAudioEnabled: boolean;
	onToggleSystemAudio: () => void;
	microphoneEnabled: boolean;
	onDisableMicrophone: () => void;
	devices: DeviceOption[];
	microphoneDeviceId?: string;
	selectedDeviceId?: string;
	onSelectDevice: (deviceId: string) => void;
}) {
	const t = useScopedT("launch");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const output = t(deviceAudio ? "ios.deviceAudio" : "recording.systemAudio");
	useEffect(() => () => requestClose(POPOVER_ID), [requestClose]);
	const activeSources = [
		microphoneEnabled ? t("recording.microphone") : null,
		systemAudioEnabled ? output : null,
	].filter((source): source is string => source !== null);
	const tooltip = t("recording.settingValue", "{{setting}}: {{value}}", {
		setting: t("recording.audioSettings", "Audio settings"),
		value: activeSources.length > 0 ? activeSources.join(", ") : t("recording.off"),
	});
	const describeSource = (setting: string, enabled: boolean) =>
		t("recording.settingValue", "{{setting}}: {{value}}", {
			setting,
			value: t(enabled ? "recording.on" : "recording.off"),
		});
	const description = [
		describeSource(t("recording.microphone"), microphoneEnabled),
		describeSource(output, systemAudioEnabled),
	].join(". ");

	return (
		<HudPopover
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					requestClose(POPOVER_ID);
					return;
				}
				if (disabled) {
					return;
				}
				requestOpen(POPOVER_ID);
			}}
			trigger={
				<Button
					variant="ghost"
					size="icon"
					iconSize="lg"
					disabled={disabled}
					aria-label={t("recording.audioSettings", "Audio settings")}
					className={microphoneEnabled || systemAudioEnabled ? "text-accent" : ""}
				>
					{microphoneEnabled ? (
						<MicrophoneIcon weight="fill" className="size-5" size={18} />
					) : systemAudioEnabled ? (
						<SpeakerHighIcon className="size-5" />
					) : (
						<MicrophoneSlashIcon className="size-5" />
					)}
				</Button>
			}
			align="start"
			label={t("recording.audioSettings", "Audio settings")}
			tooltip={tooltip}
			description={description}
		>
			{deviceAudio === "unavailable" ? (
				<div className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{output} · {t("ios.availability.unavailable")}
				</div>
			) : (
				<DropdownItem
					icon={
						systemAudioEnabled ? (
							<SpeakerHighIcon size={16} />
						) : (
							<SpeakerXIcon size={16} />
						)
					}
					selected={systemAudioEnabled}
					onClick={onToggleSystemAudio}
				>
					{output}
				</DropdownItem>
			)}
			<div className={styles.ddLabel}>{t("recording.microphone")}</div>
			{microphoneEnabled && (
				<DropdownItem
					icon={<MicrophoneSlashIcon size={16} />}
					onClick={() => {
						onDisableMicrophone();
						requestClose(POPOVER_ID);
					}}
				>
					{t("recording.turnOffMicrophone")}
				</DropdownItem>
			)}
			{!microphoneEnabled && (
				<div className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{t("recording.selectMicToEnable")}
				</div>
			)}
			{devices.map((device) => {
				const selected =
					microphoneEnabled &&
					(microphoneDeviceId === device.deviceId ||
						selectedDeviceId === device.deviceId);
				const onSelect = () => onSelectDevice(device.deviceId);
				// Native AVFoundation tokens cannot be passed to Chromium's audio meter.
				return deviceAudio ? (
					<DropdownItem
						key={device.deviceId}
						icon={
							selected ? (
								<MicrophoneIcon size={16} />
							) : (
								<MicrophoneSlashIcon size={16} />
							)
						}
						selected={selected}
						onClick={onSelect}
					>
						{device.label}
					</DropdownItem>
				) : (
					<MicDeviceRow
						key={device.deviceId}
						device={device}
						selected={selected}
						onSelect={onSelect}
					/>
				);
			})}
			{devices.length === 0 && (
				<div className="text-center text-xs text-[var(--launch-text-muted)] py-4">
					{t("recording.noMicrophonesFound")}
				</div>
			)}
		</HudPopover>
	);
}
