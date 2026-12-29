import { Modal } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { MusicNotes } from "@/components/ui/icons";
import { useI18n as useUiLocale } from "@/contexts/I18nContext";
import type { RecordingLibraryEntry } from "@/types/recordingLibrary";
import type { ProjectLibraryEntry } from "../ProjectBrowserDialog";
import { DurationBadge } from "./DurationBadge";

const isAudio = (name: string) => /\.(wav|m4a|mp3|ogg|flac)$/i.test(name);
export function RawThumbnail({
	entry,
	active,
	durationTarget,
}: {
	entry: RecordingLibraryEntry;
	active: boolean;
	durationTarget?: HTMLElement | null;
}) {
	const video = useRef<HTMLVideoElement>(null);
	const [poster, setPoster] = useState<string>();
	const [duration, setDuration] = useState<number>();
	useEffect(() => {
		let active = true;
		if (!isAudio(entry.name))
			void window.electronAPI
				.getRecordingThumbnail(entry.path)
				.then((result) => {
					if (active && result.success) setPoster(result.value);
				})
				.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [entry.path, entry.name]);
	useEffect(() => {
		const element = video.current;
		if (!element) return;
		if (!active || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			element.pause();
			element.currentTime = 0;
			return;
		}
		const timer = window.setTimeout(() => {
			element.currentTime = 0;
			void element.play().catch(() => undefined);
		}, 600);
		const stop = () => {
			if (document.hidden) element.pause();
		};
		document.addEventListener("visibilitychange", stop);
		return () => {
			clearTimeout(timer);
			element.pause();
			document.removeEventListener("visibilitychange", stop);
		};
	}, [active]);
	return (
		<div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl bg-default/60">
			{isAudio(entry.name) ? (
				<MusicNotes weight="fill" className="size-8 text-muted-foreground/40" />
			) : (
				<video
					ref={video}
					poster={poster}
					src={entry.url}
					muted
					playsInline
					preload="metadata"
					onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
					onDurationChange={(event) => setDuration(event.currentTarget.duration)}
					className="h-full w-full bg-[#e9edf5] object-contain"
					onTimeUpdate={(event) => {
						if (event.currentTarget.currentTime >= 5) event.currentTarget.pause();
					}}
				/>
			)}
			<DurationBadge seconds={duration} target={durationTarget} />
		</div>
	);
}
export function RawPreview({
	entry,
	onClose,
}: {
	entry: ProjectLibraryEntry | null;
	onClose: () => void;
}) {
	const { t: uiText } = useUiLocale();
	return (
		<Modal
			isOpen={!!entry}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<Modal.Backdrop variant="blur">
				<Modal.Container size="lg">
					<Modal.Dialog aria-label={uiText("ui.rawFilePreview")}>
						<Modal.CloseTrigger />
						<Modal.Header>
							<Modal.Heading>{entry?.name}</Modal.Heading>
						</Modal.Header>
						<Modal.Body>
							{entry?.rawSource &&
								(isAudio(entry.rawSource.name) ? (
									<audio controls src={entry.rawSource.url} className="w-full" />
								) : (
									<video
										controls
										src={entry.rawSource.url}
										className="max-h-[65vh] w-full rounded-xl"
									/>
								))}
						</Modal.Body>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
