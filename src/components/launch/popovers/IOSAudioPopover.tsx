import type { IOSCaptureSnapshot, IOSRecordingOptions } from "@/shared/iosCapture";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import { MicPopover } from "./MicPopover";
export function IOSAudioPopover({
	snapshot,
	disabled,
	onChange,
}: {
	snapshot: IOSCaptureSnapshot;
	disabled: boolean;
	onChange: (options: IOSRecordingOptions) => void;
}) {
	const { requestClose } = useLaunchPopoverCoordinator();
	const available = snapshot.source?.deviceAudio !== "unavailable";
	const deviceAudio = available && (snapshot.options?.deviceAudio ?? true);
	const microphoneToken = snapshot.options?.microphoneToken ?? null;
	const change = (options: IOSRecordingOptions) => {
		requestClose("mic");
		if (
			!disabled &&
			(options.deviceAudio !== deviceAudio || options.microphoneToken !== microphoneToken)
		)
			onChange(options);
	};
	return (
		<MicPopover
			disabled={disabled}
			deviceAudio={snapshot.source?.deviceAudio}
			systemAudioEnabled={deviceAudio}
			onToggleSystemAudio={() => change({ deviceAudio: !deviceAudio, microphoneToken })}
			microphoneEnabled={!!microphoneToken}
			onDisableMicrophone={() => change({ deviceAudio, microphoneToken: null })}
			microphoneDeviceId={microphoneToken ?? undefined}
			devices={snapshot.microphones.map((mic) => ({ deviceId: mic.token, label: mic.label }))}
			onSelectDevice={(token) => change({ deviceAudio, microphoneToken: token })}
		/>
	);
}
