import { useEffect, useState, useSyncExternalStore } from "react";
import { AnnotationOverlay } from "../AnnotationOverlay";
import { authoredBounds, evaluateScene, nudgeProjectedMaskAxis } from "../annotations/scene";
import { DrawingAnnotationCanvas } from "../DrawingAnnotationCanvas";
import type { PlaybackViewInput } from "./PlaybackView";

type Props = Pick<
	PlaybackViewInput,
	| "annotationFrameStore"
	| "clipPlaybackRef"
	| "annotationRegions"
	| "overlayRef"
	| "annotationRecordingRect"
	| "onSelectAnnotation"
	| "selectedAnnotationId"
	| "onAnnotationPositionChange"
	| "onAnnotationSizeChange"
	| "onAnnotationBoundsChange"
	| "onAnnotationContentChange"
	| "onAnnotationDelete"
>;

export function PlaybackAnnotations({
	annotationFrameStore,
	clipPlaybackRef,
	annotationRegions,
	overlayRef,
	annotationRecordingRect,
	onSelectAnnotation,
	selectedAnnotationId,
	onAnnotationPositionChange,
	onAnnotationSizeChange,
	onAnnotationBoundsChange,
	onAnnotationContentChange,
	onAnnotationDelete,
}: Props) {
	const annotationFrame = useSyncExternalStore(
		annotationFrameStore.subscribe,
		annotationFrameStore.getSnapshot,
	);
	const layers = evaluateScene(annotationRegions ?? [], annotationFrame);
	const { crop } = annotationFrame;
	const [pickedArea, setPickedArea] = useState<{ id: string; index: number }>();
	const selectedLayers = layers.filter(
		({ annotation }) => annotation.id === selectedAnnotationId,
	);
	const selectedLayer =
		(pickedArea &&
			pickedArea.id === selectedAnnotationId &&
			selectedLayers.find(({ areaIndex }) => areaIndex === pickedArea.index)) ||
		selectedLayers[0];
	const selected = selectedLayer?.annotation;
	const selectedBase = selectedLayer?.base;
	const selectedAreaIndex = selectedLayer?.areaIndex;
	useEffect(() => {
		if (!selected || !selectedBase) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			const target = event.target as HTMLElement | null;
			if (
				event.defaultPrevented ||
				target?.isContentEditable ||
				event.isComposing ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				target?.closest(
					"input, textarea, select, [contenteditable='true'], [role='slider'], [role='combobox'], [role='menu'], [role='dialog']",
				)
			)
				return;
			if (event.key === "Escape") {
				event.preventDefault();
				onSelectAnnotation?.(null);
				return;
			}
			if ((event.key === "Delete" || event.key === "Backspace") && onAnnotationDelete) {
				event.preventDefault();
				onAnnotationDelete(selected.id);
				return;
			}
			const step = event.shiftKey ? 5 : 1;
			const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
			const dy = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
			if (!dx && !dy) return;
			event.preventDefault();
			const position = selected.maskGroup?.scanCrop
				? {
						x: nudgeProjectedMaskAxis(selected.position.x, selected.size.width, dx),
						y: nudgeProjectedMaskAxis(selected.position.y, selected.size.height, dy),
					}
				: {
						x: Math.max(
							-selected.size.width / 2,
							Math.min(100 - selected.size.width / 2, selected.position.x + dx),
						),
						y: Math.max(
							-selected.size.height / 2,
							Math.min(100 - selected.size.height / 2, selected.position.y + dy),
						),
					};
			const bounds = authoredBounds(
				selectedBase,
				selected,
				{ position, size: selected.size },
				crop,
			);
			if (selectedAreaIndex === undefined)
				onAnnotationPositionChange?.(selected.id, bounds.position);
			else onAnnotationBoundsChange?.(selected.id, bounds, selectedAreaIndex);
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [
		selectedBase,
		selected,
		selectedAreaIndex,
		crop,
		onSelectAnnotation,
		onAnnotationBoundsChange,
		onAnnotationPositionChange,
		onAnnotationDelete,
	]);

	return layers.map(({ base, annotation, pose, areaIndex }) =>
		annotation.type === "drawing" ? (
			<DrawingAnnotationCanvas
				crop={crop}
				pose={pose}
				key={annotation.id}
				annotation={annotation}
				timeMs={annotationFrame.timeMs}
				recordingRect={{
					x: annotationRecordingRect.x,
					y: annotationRecordingRect.y,
					width: annotationRecordingRect.width || overlayRef.current?.clientWidth || 800,
					height:
						annotationRecordingRect.height || overlayRef.current?.clientHeight || 600,
				}}
				sceneTransform={annotationFrame.transform}
			/>
		) : (
			<AnnotationOverlay
				key={areaIndex === undefined ? annotation.id : `${annotation.id}:area:${areaIndex}`}
				annotation={annotation}
				pose={pose}
				isSelected={annotation.id === selectedAnnotationId}
				containerWidth={
					annotationRecordingRect.width || overlayRef.current?.clientWidth || 800
				}
				containerHeight={
					annotationRecordingRect.height || overlayRef.current?.clientHeight || 600
				}
				recordingRect={
					annotation.type === "shortcut" && overlayRef.current
						? {
								x: 0,
								y: 0,
								width: overlayRef.current.clientWidth,
								height: overlayRef.current.clientHeight,
							}
						: {
								x: annotationRecordingRect.x,
								y: annotationRecordingRect.y,
								width:
									annotationRecordingRect.width ||
									overlayRef.current?.clientWidth ||
									800,
								height:
									annotationRecordingRect.height ||
									overlayRef.current?.clientHeight ||
									600,
							}
				}
				sceneTransform={annotationFrame.transform}
				onPositionChange={(id, position) => {
					const bounds = authoredBounds(
						base,
						annotation,
						{ position, size: annotation.size },
						crop,
					);
					if (areaIndex === undefined) onAnnotationPositionChange?.(id, bounds.position);
					else onAnnotationBoundsChange?.(id, bounds, areaIndex);
				}}
				onSizeChange={(id, size) => {
					const bounds = authoredBounds(
						base,
						annotation,
						{ position: annotation.position, size },
						crop,
					);
					if (areaIndex === undefined) onAnnotationSizeChange?.(id, bounds.size);
					else onAnnotationBoundsChange?.(id, bounds, areaIndex);
				}}
				onBoundsChange={
					onAnnotationBoundsChange &&
					((id, bounds) =>
						onAnnotationBoundsChange(
							id,
							authoredBounds(base, annotation, bounds, crop),
							areaIndex,
						))
				}
				onClick={(id) => {
					setPickedArea(areaIndex === undefined ? undefined : { id, index: areaIndex });
					onSelectAnnotation?.(id);
				}}
				onContentChange={onAnnotationContentChange}
				onDelete={onAnnotationDelete}
				onTextEditStart={() => clipPlaybackRef.current?.pause()}
				zIndex={annotation.zIndex}
				isSelectedBoost={annotation.id === selectedAnnotationId}
			/>
		),
	);
}
