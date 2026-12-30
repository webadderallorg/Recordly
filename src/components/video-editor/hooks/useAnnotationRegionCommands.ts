import type { Span } from "dnd-timeline";
import { type Dispatch, type MutableRefObject, useMemo } from "react";
import type { ShortcutStyle } from "@/components/video-editor/types";
import { useScopedT } from "@/contexts/I18nContext";
import { groupMaskMatches, type MaskMatch } from "../annotations/detection";
import {
	type AnnotationCommand,
	type AnnotationEdit,
	type Bounds,
	createAnnotation,
} from "../annotations/model";
import type { AnnotationRegion, AnnotationType, BlurMode, CropRegion, FigureData } from "../types";

export { clampSpotlightOpacity } from "../types";

interface Params {
	handleSeek?: (time: number, options?: { pause?: boolean }) => void;
	onSelectAnnotation: (id: string | null) => void;
	dispatchAnnotation: Dispatch<AnnotationCommand>;
	nextAnnotationIdRef: MutableRefObject<number>;
	nextAnnotationZIndexRef: MutableRefObject<number>;
}

export function useAnnotationRegionCommands({
	handleSeek,
	dispatchAnnotation,
	onSelectAnnotation,
	nextAnnotationIdRef,
	nextAnnotationZIndexRef,
}: Params) {
	const te = useScopedT("editing");
	return useMemo(() => {
		const edit = (id: string, edit: AnnotationEdit) =>
			dispatchAnnotation({ op: "edit", id, edit });
		const placeholder = te("enterText", "Enter text...");
		function insert(
			inputs: Array<
				Partial<AnnotationRegion> & Pick<AnnotationRegion, "startMs" | "endMs" | "type">
			>,
		) {
			const regions = inputs.map((input) =>
				createAnnotation({
					...input,
					id: `annotation-${nextAnnotationIdRef.current++}`,
					zIndex: nextAnnotationZIndexRef.current++,
				}),
			);
			if (regions.length) {
				dispatchAnnotation({ op: "insert", regions });
				onSelectAnnotation(regions[0].id);
			}
			return regions;
		}
		return {
			addShortcuts: (
				blocks: ReturnType<typeof import("../annotations/shortcuts").buildShortcutBlocks>,
			) => insert(blocks),
			handleShortcutStyleChange: (id: string, style: ShortcutStyle) =>
				edit(id, { op: "shortcutStyle", style }),
			handleAnnotationAdded(
				span: Span,
				trackIndex = 0,
				type: AnnotationType = "text",
				placement?: Bounds,
			) {
				insert([
					{
						startMs: span.start,
						endMs: span.end,
						type,
						trackIndex,
						content:
							type === "shortcut"
								? /Mac/.test(globalThis.navigator?.platform ?? "")
									? "Cmd+C"
									: "Ctrl+C"
								: type === "text"
									? placeholder
									: "",
						...placement,
					},
				]);
			},
			duplicateAnnotation(
				region: AnnotationRegion,
				span: Pick<AnnotationRegion, "startMs" | "endMs">,
			) {
				return insert([{ ...region, ...span }])[0];
			},
			addPrivacyMasks(matches: MaskMatch[], scanCrop: CropRegion, firstTrack: number) {
				const group = groupMaskMatches(matches, scanCrop);
				if (group)
					insert([
						{ ...group, trackIndex: firstTrack, type: "blur", blurColor: "#000000" },
					]);
			},
			handleAnnotationSpanChange: (id: string, span: Span, trackIndex?: number) =>
				edit(id, { op: "span", ...span, trackIndex }),
			handleAnnotationDelete: (id: string) => dispatchAnnotation({ op: "delete", id }),
			handleClearMasks: () => dispatchAnnotation({ op: "clear-masks" }),
			handleAnnotationContentChange: (
				id: string,
				content: string,
				target?: "text" | "image",
			) => edit(id, { op: "content", content, target }),
			handleAnnotationTypeChange: (id: string, type: AnnotationType) =>
				edit(id, { op: "type", type, placeholder }),
			handleAnnotationStyleChange: (id: string, style: Partial<AnnotationRegion["style"]>) =>
				edit(id, { op: "style", style }),
			handleAnnotationFigureDataChange: (id: string, data: FigureData) =>
				edit(id, { op: "figure", data }),
			handleAnnotationSpotlightOpacityChange: (id: string, value: number) =>
				edit(id, { op: "spotlight-opacity", value }),
			handleAnnotationDisabledChange: (id: string, disabled: boolean) =>
				edit(id, { op: "spotlight-disabled", disabled }),
			handleApplySpotlightOpacityToAll: (value: number) =>
				dispatchAnnotation({ op: "all-spotlight-opacity", value }),
			handleAnnotationFocusStart: (startMs: number) => {
				if (Number.isFinite(startMs))
					handleSeek?.(Math.max(0, startMs) / 1000, { pause: true });
			},
			handleAnnotationBlurIntensityChange: (id: string, blurIntensity: number) =>
				edit(id, { op: "mask", settings: { blurIntensity } }),
			handleAnnotationBlurModeChange: (id: string, blurMode: BlurMode) =>
				edit(id, { op: "mask", settings: { blurMode } }),
			handleAnnotationBlurColorChange: (id: string, blurColor: string) =>
				edit(id, { op: "mask", settings: { blurColor } }),
			handleAnnotationPositionChange: (id: string, position: AnnotationRegion["position"]) =>
				edit(id, { op: "bounds", bounds: { position } }),
			handleAnnotationSizeChange: (id: string, size: AnnotationRegion["size"]) =>
				edit(id, { op: "bounds", bounds: { size } }),
			handleAnnotationBoundsChange: (id: string, bounds: Bounds, areaIndex?: number) =>
				edit(id, { op: "bounds", bounds, areaIndex }),
		};
	}, [
		te,
		handleSeek,
		dispatchAnnotation,
		onSelectAnnotation,
		nextAnnotationIdRef,
		nextAnnotationZIndexRef,
	]);
}
