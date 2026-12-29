import { Card } from "@heroui/react";
import { useLayoutEffect, useRef } from "react";
import { useFocusVisible } from "react-aria";
import { Button } from "@/components/ui/button";
import { Trash as Trash2 } from "@/components/ui/icons";
import type { EditorEffectSection } from "@/components/video-editor/types";
import { cn } from "@/lib/utils";

import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import { useScrollFade } from "./useScrollFade";
import { useSettingsTranslations } from "./useSettingsTranslations";

export const settingsPanelShellKeys = [
	"webcam",
	"onClearWebcam",
	"activeEffectSection",
	"selectedZoomId",
	"onZoomDelete",
	"onClearZooms",
	"selectedClipId",
	"onClipDelete",
	"selectedAudioId",
	"onAudioDelete",
	"selectedAnnotationId",
	"onAnnotationDelete",
] as const;
type Props = Pick<ResolvedSettingsPanelProps, (typeof settingsPanelShellKeys)[number]> & {
	activeEffectSection: EditorEffectSection;
	children: React.ReactNode;
};
export function SettingsPanelShell(props: Props) {
	const {
		webcam,
		onClearWebcam,
		activeEffectSection,
		selectedZoomId,
		onZoomDelete,
		onClearZooms,
		selectedClipId,
		onClipDelete,
		selectedAudioId,
		onAudioDelete,
		selectedAnnotationId,
		onAnnotationDelete,
	} = props;
	const { tSettings } = useSettingsTranslations();
	const { children } = props;
	const scrollRef = useRef<HTMLDivElement>(null);
	const sectionRef = useRef<HTMLDivElement>(null);
	const previousSection = useRef(activeEffectSection);
	const { isFocusVisible } = useFocusVisible();
	const scrollFade = useScrollFade(scrollRef, activeEffectSection);
	useLayoutEffect(() => {
		if (activeEffectSection && scrollRef.current) scrollRef.current.scrollTop = 0;
	}, [activeEffectSection]);
	useLayoutEffect(() => {
		if (previousSection.current === activeEffectSection) return;
		previousSection.current = activeEffectSection;
		if (!isFocusVisible) sectionRef.current?.classList.add("motion-enter");
	}, [activeEffectSection, isFocusVisible]);
	return (
		<Card className="settings-panel flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-none bg-transparent p-0 shadow-none">
			<div
				ref={scrollRef}
				className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-5 pb-6 pt-1 scroll-shadow scroll-shadow--vertical scroll-shadow--fade scroll-shadow--hide-scrollbar [--scroll-shadow-size:16px]"
				data-scroll-shadow-mode={scrollFade}
			>
				{activeEffectSection === "settings" ? (
					children
				) : (
					<div key={activeEffectSection} ref={sectionRef}>
						{children}
					</div>
				)}
			</div>

			<div
				className={cn(
					"shrink-0 px-5 py-4",
					(() => {
						if (activeEffectSection === "webcam" && webcam?.sourcePath) return false;
						if (activeEffectSection === "clip" && selectedClipId) return false;
						if (activeEffectSection === "zoom" && selectedZoomId) return false;
						if (activeEffectSection === "audio" && selectedAudioId) return false;
						if (selectedAnnotationId) return false; // Annotation editor handles its own but let's see
						return true;
					})() && "hidden",
				)}
			>
				{activeEffectSection === "webcam" && webcam?.sourcePath && (
					<div className="flex gap-2">
						<Button
							type="button"
							variant="destructive-soft"
							size="sm"
							onClick={onClearWebcam}
							disabled={!onClearWebcam}
							className="h-9 min-w-0 flex-1 gap-1.5 px-2 text-xs"
						>
							<Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
							{tSettings("effects.removeWebcamFootage")}
						</Button>
					</div>
				)}
				{activeEffectSection === "clip" && selectedClipId && (
					<Button
						onClick={() => {
							if (selectedClipId && onClipDelete) onClipDelete(selectedClipId);
						}}
						variant="destructive-soft"
						size="sm"
						className="h-9 w-full gap-2 text-xs"
					>
						<Trash2 className="h-3 w-3" />
						{tSettings("clip.delete", "Delete Clip")}
					</Button>
				)}
				{activeEffectSection === "zoom" && selectedZoomId && (
					<div className="flex flex-col gap-2">
						<Button
							onClick={() => onZoomDelete?.(selectedZoomId)}
							variant="destructive-soft"
							size="sm"
							className="h-9 w-full gap-2 text-xs"
						>
							<Trash2 className="h-3 w-3" />
							{tSettings("zoom.deleteZoom", "Delete Zoom")}
						</Button>
						{onClearZooms && (
							<Button
								onClick={onClearZooms}
								variant="destructive-soft"
								size="sm"
								className="h-9 w-full gap-2 text-xs"
							>
								<Trash2 className="h-3 w-3" aria-hidden="true" />
								{tSettings("zoom.clearAllZooms")}
							</Button>
						)}
					</div>
				)}
				{activeEffectSection === "audio" && selectedAudioId && (
					<Button
						onClick={() => {
							if (selectedAudioId && onAudioDelete) onAudioDelete(selectedAudioId);
						}}
						variant="destructive-soft"
						size="sm"
						className="h-9 w-full gap-2 text-xs"
					>
						<Trash2 className="h-3 w-3" />
						{tSettings("audio.deleteRegion", "Delete Audio")}
					</Button>
				)}
				{selectedAnnotationId && (
					<Button
						onClick={() => {
							if (selectedAnnotationId && onAnnotationDelete)
								onAnnotationDelete(selectedAnnotationId);
						}}
						variant="destructive-soft"
						size="sm"
						className="h-9 w-full gap-2 text-xs"
					>
						<Trash2 className="h-3 w-3" />
						{tSettings("annotation.delete", "Delete Annotation")}
					</Button>
				)}
			</div>
		</Card>
	);
}
