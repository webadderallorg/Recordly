import { type RefObject, useEffect, useRef } from "react";
import type { useShortcuts } from "@/contexts/ShortcutsContext";
import {
	matchesShortcut,
	REDO_SHORTCUT,
	UNDO_SHORTCUT,
	WINDOWS_LINUX_REDO_SHORTCUT,
} from "@/lib/shortcuts";
import type { useTimelineState } from "../state/useTimelineState";
import type { VideoPlaybackRef } from "../VideoPlayback";

type Input = {
	timeline: ReturnType<typeof useTimelineState>;
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	shortcuts: ReturnType<typeof useShortcuts>["shortcuts"];
	isMac: boolean;
	handleUndo: () => void;
	handleRedo: () => void;
	startPlayback: () => void;
	stepFrameBackward?: () => void;
	stepFrameForward?: () => void;
	stepTimeSeconds?: (seconds: number) => void;
	handlePreviewSkip?: (direction: "backward" | "forward") => void;
};

export function useEditorGlobalInteractions({
	timeline,
	videoPlaybackRef,
	shortcuts,
	isMac,
	handleUndo,
	handleRedo,
	startPlayback,
	stepFrameBackward,
	stepFrameForward,
	stepTimeSeconds,
	handlePreviewSkip,
}: Input) {
	const heldPlaybackKey = useRef<string | null>(null);

	useEffect(() => {
		const consumePlaybackKey = (event: KeyboardEvent) => {
			event.preventDefault();
			// React Aria buttons also handle Space. Own both halves of this shortcut
			// so their press handler cannot toggle playback a second time.
			event.stopImmediatePropagation();
		};
		const keyIdentity = (event: KeyboardEvent) => event.code || event.key.toLowerCase();
		const handleKeyUp = (event: KeyboardEvent) => {
			if (heldPlaybackKey.current !== keyIdentity(event)) return;
			heldPlaybackKey.current = null;
			consumePlaybackKey(event);
		};
		const releasePlaybackKey = () => {
			heldPlaybackKey.current = null;
		};
		const isEditable = (target: HTMLElement | null) =>
			target instanceof HTMLInputElement ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			target?.isContentEditable;

		// Run after focused controls and annotation nudges have handled their own arrows.
		const handleStepKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey)
				return;
			const target = event.target as HTMLElement | null;
			if (
				isEditable(target) ||
				target?.closest?.(
					'[data-recording-library], [data-inline-crop], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"], [role="slider"], [role="tab"], [role="radiogroup"]',
				)
			)
				return;
			const left = event.key === "ArrowLeft";
			const right = event.key === "ArrowRight";
			if (event.altKey || event.shiftKey) {
				if ((!left && !right) || (event.altKey && event.shiftKey)) return;
				if (event.altKey && handlePreviewSkip) {
					event.preventDefault();
					handlePreviewSkip(left ? "backward" : "forward");
				} else if (event.shiftKey && stepTimeSeconds) {
					event.preventDefault();
					stepTimeSeconds(left ? -1 : 1);
				}
				return;
			}
			if ((left || event.key === ",") && stepFrameBackward) {
				event.preventDefault();
				stepFrameBackward();
			} else if ((right || event.key === ".") && stepFrameForward) {
				event.preventDefault();
				stepFrameForward();
			}
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (heldPlaybackKey.current === keyIdentity(event)) {
				consumePlaybackKey(event);
				return;
			}
			if (event.defaultPrevented || event.isComposing) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest?.("[data-recording-library], [data-inline-crop]")) return;
			const editable = isEditable(target);
			const key = event.key.toLowerCase();

			const undo = matchesShortcut(event, UNDO_SHORTCUT, isMac);
			const redo =
				matchesShortcut(event, REDO_SHORTCUT, isMac) ||
				(!isMac &&
					!event.metaKey &&
					matchesShortcut(event, WINDOWS_LINUX_REDO_SHORTCUT, false));
			if (undo || redo) {
				if (!editable) {
					event.preventDefault();
					if (redo) handleRedo();
					else handleUndo();
				}
				return;
			}
			if (!matchesShortcut(event, shortcuts.playPause, isMac)) return;
			// Range inputs keep focus after an adjustment and do not use Space.
			const spaceOnSlider =
				key === " " && target instanceof HTMLInputElement && target.type === "range";
			if (editable && !spaceOnSlider) return;
			if (key === " " && target?.closest?.("[data-retain-space]")) return;
			if (
				target?.closest?.(
					'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
				)
			)
				return;
			consumePlaybackKey(event);
			if (event.repeat) return;
			heldPlaybackKey.current = keyIdentity(event);
			const playback = videoPlaybackRef.current;
			if (!playback?.video) return;
			if (!playback.isPlaying) startPlayback();
			else playback.pause();
		};
		window.addEventListener("keydown", handleKeyDown, { capture: true });
		window.addEventListener("keydown", handleStepKeyDown);
		window.addEventListener("keyup", handleKeyUp, { capture: true });
		window.addEventListener("blur", releasePlaybackKey);
		return () => {
			window.removeEventListener("keydown", handleKeyDown, { capture: true });
			window.removeEventListener("keydown", handleStepKeyDown);
			window.removeEventListener("keyup", handleKeyUp, { capture: true });
			window.removeEventListener("blur", releasePlaybackKey);
		};
	}, [
		shortcuts,
		isMac,
		handleUndo,
		handleRedo,
		startPlayback,
		videoPlaybackRef,
		stepFrameBackward,
		stepFrameForward,
		stepTimeSeconds,
		handlePreviewSkip,
	]);

	useEffect(() => {
		if (
			timeline.selectedZoomId &&
			!timeline.zoomRegions.some(({ id }) => id === timeline.selectedZoomId)
		) {
			timeline.setSelectedZoomId(null);
		}
	}, [timeline.selectedZoomId, timeline.zoomRegions, timeline.setSelectedZoomId]);
	useEffect(() => {
		if (
			timeline.selectedAnnotationId &&
			!timeline.annotationRegions.some(({ id }) => id === timeline.selectedAnnotationId)
		) {
			timeline.setSelectedAnnotationId(null);
		}
	}, [
		timeline.selectedAnnotationId,
		timeline.annotationRegions,
		timeline.setSelectedAnnotationId,
	]);
	useEffect(() => {
		if (
			timeline.selectedAudioId &&
			!timeline.audioRegions.some(({ id }) => id === timeline.selectedAudioId)
		) {
			timeline.setSelectedAudioId(null);
		}
	}, [timeline.selectedAudioId, timeline.audioRegions, timeline.setSelectedAudioId]);
	useEffect(() => {
		if (
			timeline.selectedCaptionId &&
			!timeline.autoCaptions.some(({ id }) => id === timeline.selectedCaptionId)
		) {
			timeline.setSelectedCaptionId(null);
		}
	}, [timeline.selectedCaptionId, timeline.autoCaptions, timeline.setSelectedCaptionId]);
}
