import { Button, Tooltip } from "@heroui/react";
import { PauseIcon, PlayIcon, Trash } from "@/components/ui/icons";
import { SlidingHighlight } from "@/components/ui/sliding-highlight";
import { useScopedT } from "@/contexts/I18nContext";
import { useRecordingShortcuts } from "@/hooks/useRecordingShortcuts";
import { formatGlobalShortcut } from "@/lib/globalShortcut";
import styles from "./LaunchWindow.module.css";
import { RecordingMicLevel } from "./RecordingMicLevel";

interface RecordingControlsProps {
	paused: boolean;
	busy?: boolean;
	elapsed: number;
	microphoneEnabled?: boolean;
	microphoneDeviceId?: string;
	microphoneTrack?: MediaStreamTrack | null;
	onPauseResume: () => void;
	onStopRecording: () => void;
	onCancelRecording: () => void | Promise<unknown>;
	formatTime: (seconds: number) => string;
}

export function RecordingControls({
	paused,
	busy = false,
	elapsed,
	microphoneEnabled = false,
	microphoneDeviceId,
	microphoneTrack,
	onPauseResume,
	onStopRecording,
	onCancelRecording,
	formatTime,
}: RecordingControlsProps) {
	const t = useScopedT("launch");
	const captureT = useScopedT("capture");
	const [{ pauseRecording: pauseShortcut }] = useRecordingShortcuts();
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
			{microphoneEnabled && (
				<RecordingMicLevel
					deviceId={microphoneDeviceId}
					track={microphoneTrack}
					paused={paused}
				/>
			)}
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
					{pauseShortcut &&
						` (${formatGlobalShortcut(pauseShortcut, /Mac/i.test(navigator.platform))})`}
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
