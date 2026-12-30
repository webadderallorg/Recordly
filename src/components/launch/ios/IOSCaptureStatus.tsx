import type { IOSCaptureSnapshot } from "@/shared/iosCapture";
import { getIOSCapturePresentation } from "@/lib/iosCapturePresentation";
import { useScopedT } from "@/contexts/I18nContext";
import { RecordingControls } from "../RecordingControls";

export function IOSCaptureStatus({
	snapshot,
	onStop,
	onCancel,
}: {
	snapshot: IOSCaptureSnapshot;
	onStop: () => void;
	onCancel: () => void;
}) {
	const t = useScopedT("launch");
	const presentation = getIOSCapturePresentation(snapshot);
	return (
		<div className="flex items-center gap-3 text-xs">
			<div
				className={
					!presentation.errorKey && !presentation.warningKeys.length
						? "sr-only"
						: undefined
				}
			>
				<span role="status" aria-live="polite">
					{t(presentation.statusKey)}
				</span>
				<span className="sr-only">
					{presentation.audioStatusKeys.map((key) => t(key)).join(" · ")}
				</span>
				{presentation.errorKey && <p role="alert">{t(presentation.errorKey)}</p>}
				{presentation.warningKeys.length > 0 && (
					<div role="status" aria-live="polite" className="max-w-64 whitespace-normal">
						{presentation.warningKeys.map((key) => (
							<p key={key}>{t(key)}</p>
						))}
					</div>
				)}
			</div>
			{presentation.canStop ? (
				<RecordingControls
					paused={false}
					elapsed={Math.floor(snapshot.elapsedMs / 1000)}
					formatTime={(seconds) =>
						snapshot.phase === "starting"
							? "…"
							: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
					}
					onStopRecording={onStop}
					onCancelRecording={onCancel}
				/>
			) : (
				<span role="status">{t(presentation.statusKey)}</span>
			)}
		</div>
	);
}
