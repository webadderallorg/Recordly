import { Button, Tooltip } from "@heroui/react";
import { PauseIcon, PlayIcon, SpeakerHighIcon, SpeakerXIcon, Trash } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { useScopedT } from "@/contexts/I18nContext";
import styles from "./LaunchWindow.module.css";

interface RecordingControlsProps {
	systemAudioEnabled: boolean;
	paused: boolean;
	busy?: boolean;
	elapsed: number;
	onPauseResume: () => void;
	onStopRecording: () => void;
	onCancelRecording: () => void | Promise<unknown>;
	formatTime: (seconds: number) => string;
}

export function RecordingControls({
	systemAudioEnabled,
	paused,
	busy = false,
	elapsed,
	onPauseResume,
	onStopRecording,
	onCancelRecording,
	formatTime,
}: RecordingControlsProps) {
	const t = useScopedT("launch");
	const captureT = useScopedT("capture");
	return (
		<div
			role="group"
			aria-label={captureT("recordingControls")}
			className={`${styles.captureControls} sliding-highlight-group`}
		>
			<SlidingHighlight items=".button--ghost" />
			<Tooltip>
				<Button
					isIconOnly
					variant="ghost"
					isDisabled={busy}
					className={styles.hudAction}
					aria-label={t("recording.stop")}
					onPress={onStopRecording}
				>
					<span aria-hidden="true" className="size-4 rounded-[3px] bg-danger" />
				</Button>
				<Tooltip.Content>{t("recording.stop")}</Tooltip.Content>
			</Tooltip>
			<div className={styles.recordingTimer}>
				<span role="timer" aria-live="off" className="text-base font-semibold tabular-nums">
					{formatTime(elapsed).replace(/^0(?=\d:)/, "")}
				</span>
			</div>
			<span
				role="img"
				title={t(
					"recording.systemAudioToggleDisabledTip",
					"System audio cannot be toggled during recording",
				)}
				aria-label={t("recording.settingValue", "{{setting}}: {{value}}", {
					setting: t("recording.systemAudio"),
					value: t(systemAudioEnabled ? "recording.on" : "recording.off"),
				})}
			>
				{systemAudioEnabled ? <SpeakerHighIcon size={18} /> : <SpeakerXIcon size={18} />}
			</span>
			<span aria-hidden="true" className={styles.captureDivider} />
			<Tooltip>
				<Button
					isIconOnly
					variant="ghost"
					isDisabled={busy}
					className={styles.hudAction}
					onPress={onPauseResume}
					aria-label={paused ? t("recording.resume") : t("recording.pause")}
				>
					{paused ? (
						<PlayIcon weight="fill" className="size-5" />
					) : (
						<PauseIcon weight="fill" className="size-5" />
					)}
				</Button>
				<Tooltip.Content>
					{paused ? t("recording.resume") : t("recording.pause")}
				</Tooltip.Content>
			</Tooltip>
			<Tooltip>
				<Button
					isIconOnly
					variant="ghost"
					isDisabled={busy}
					className={styles.hudAction}
					aria-label={captureT("discardRecording")}
					onPress={onCancelRecording}
				>
					<Trash className="size-5" />
				</Button>
				<Tooltip.Content>{captureT("discardRecording")}</Tooltip.Content>
			</Tooltip>
		</div>
	);
}
