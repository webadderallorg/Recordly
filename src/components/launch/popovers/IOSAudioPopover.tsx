import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
	MicrophoneIcon,
	MicrophoneSlashIcon,
	SpeakerHighIcon,
	SpeakerXIcon,
} from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import type { IOSCaptureSnapshot, IOSRecordingOptions } from "@/shared/iosCapture";
import styles from "../LaunchWindow.module.css";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import { DropdownItem, HudPopover } from "./PopoverScaffold";

const POPOVER_ID = "ios-audio";

export function IOSAudioPopover({
	snapshot,
	disabled,
	onChange,
}: {
	snapshot: IOSCaptureSnapshot;
	disabled: boolean;
	onChange: (options: IOSRecordingOptions) => void;
}) {
	const t = useScopedT("launch");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	// Unplugging can remove the trigger without a popover close event.
	useEffect(() => () => requestClose(POPOVER_ID), [requestClose]);
	const available = snapshot.source?.deviceAudio !== "unavailable";
	const deviceAudio = available && (snapshot.options?.deviceAudio ?? true);
	const microphoneToken = snapshot.options?.microphoneToken ?? null;
	const label = t("recording.audioSettings");
	const Icon = microphoneToken
		? MicrophoneIcon
		: deviceAudio
			? SpeakerHighIcon
			: MicrophoneSlashIcon;
	const change = (options: IOSRecordingOptions) => {
		requestClose(POPOVER_ID);
		if (
			!disabled &&
			(options.deviceAudio !== deviceAudio || options.microphoneToken !== microphoneToken)
		)
			onChange(options);
	};
	return (
		<HudPopover
			open={isOpen(POPOVER_ID)}
			onOpenChange={(open) =>
				open && !disabled ? requestOpen(POPOVER_ID) : requestClose(POPOVER_ID)
			}
			label={label}
			tooltip={label}
			sideOffset={16}
			trigger={
				<Button
					variant="ghost"
					size="icon"
					iconSize="lg"
					disabled={disabled}
					aria-label={label}
					className={microphoneToken || deviceAudio ? "text-accent" : ""}
				>
					<Icon className="size-5" />
				</Button>
			}
		>
			{available ? (
				<DropdownItem
					icon={deviceAudio ? <SpeakerHighIcon size={16} /> : <SpeakerXIcon size={16} />}
					selected={deviceAudio}
					onClick={() => change({ deviceAudio: !deviceAudio, microphoneToken })}
				>
					{t("ios.deviceAudio")}
				</DropdownItem>
			) : (
				<div className="px-3 py-2 text-xs text-[var(--launch-text-muted)]">
					{t("ios.deviceAudio")} · {t("ios.availability.unavailable")}
				</div>
			)}
			{(snapshot.microphones.length > 0 || microphoneToken) && (
				<>
					<div className={styles.ddLabel}>{t("recording.microphone")}</div>
					<DropdownItem
						icon={<MicrophoneSlashIcon size={16} />}
						selected={!microphoneToken}
						onClick={() => change({ deviceAudio, microphoneToken: null })}
					>
						{t("ios.narrationOff")}
					</DropdownItem>
					{snapshot.microphones.map((mic) => (
						<DropdownItem
							key={mic.token}
							icon={<MicrophoneIcon size={16} />}
							selected={mic.token === microphoneToken}
							onClick={() => change({ deviceAudio, microphoneToken: mic.token })}
						>
							{mic.label}
						</DropdownItem>
					))}
				</>
			)}
		</HudPopover>
	);
}
