import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Rnd } from "react-rnd";
import { useScopedT } from "@/contexts/I18nContext";
import { SPOTLIGHT_CORNER_RADIUS } from "@/lib/spotlight/spotlightMask";
import { getSquircleCssRadius } from "@/lib/geometry/squircle";
import { cn } from "@/lib/utils";
import { getArrowComponent } from "./ArrowSvgs";
import type { resolveAnnotationMotion } from "./annotationMotion";
import {
	type AnnotationBounds,
	annotationGeometry,
	type Rect,
	type SceneTransform,
} from "./annotations/geometry";
import { isOpaqueHexColor } from "./annotations/mask";
import { ShortcutCaps } from "./annotations/ShortcutCaps";
import { shortcutBlurPx } from "./annotations/shortcuts";
import { type AnnotationRegion, BASE_PREVIEW_WIDTH, BLUR_ANNOTATION_STRENGTH } from "./types";

interface AnnotationOverlayProps {
	annotation: AnnotationRegion;
	pose?: ReturnType<typeof resolveAnnotationMotion>;
	isSelected: boolean;
	containerWidth: number;
	containerHeight: number;
	recordingRect: Rect;
	sceneTransform: SceneTransform;
	interactionScale?: number;
	onPositionChange: (id: string, position: { x: number; y: number }) => void;
	onBoundsChange?: (id: string, bounds: AnnotationBounds) => void;
	onSizeChange: (id: string, size: { width: number; height: number }) => void;
	onClick: (id: string) => void;
	onContentChange?: (id: string, content: string) => void;
	onDelete?: (id: string) => void;
	onTextEditStart?: () => void;
	zIndex: number;
	isSelectedBoost: boolean; // Boost z-index when selected for easy editing
}

const handleStyle = { width: 22, height: 22, display: "grid", placeItems: "center" };

function resizeHandle(corner: string) {
	return (
		<span
			data-annotation-resize={corner}
			className="block size-2.5 rounded-full border-2 border-accent bg-white shadow-sm pointer-events-auto"
		/>
	);
}

/** Render an annotation in preview space with editor drag and resize controls. */
export function AnnotationOverlay({
	annotation,
	pose,
	isSelected,
	containerWidth,
	containerHeight,
	recordingRect,
	sceneTransform,
	interactionScale = 1,
	onPositionChange,
	onBoundsChange,
	onSizeChange,
	onClick,
	onContentChange,
	onDelete,
	onTextEditStart,
	zIndex,
	isSelectedBoost,
}: AnnotationOverlayProps) {
	const te = useScopedT("editing");
	const safeRecordingRect =
		recordingRect.width > 0 && recordingRect.height > 0
			? recordingRect
			: {
					x: 0,
					y: 0,
					width: Math.max(1, containerWidth),
					height: Math.max(1, containerHeight),
				};
	const geometry = annotationGeometry(annotation, safeRecordingRect, sceneTransform, pose);
	const { x, y, width, height } = geometry.frame;
	const sizeScale = (geometry.unitX * 100) / BASE_PREVIEW_WIDTH;

	const snapshot = { geometry, onBoundsChange, onPositionChange, onSizeChange };
	const gesture = useRef(snapshot);
	const resizeDelta = useRef({ width: 0, height: 0 });
	const dragOrigin = useRef({ x, y });
	const rndRef = useRef<Rnd>(null);
	const textInputRef = useRef<HTMLTextAreaElement>(null);
	const [editingId, setEditingId] = useState<string | null>(null);
	const isEditing = editingId === annotation.id && annotation.type === "text";

	const beginTextEdit = () => {
		if (isEditing || annotation.type !== "text" || !onContentChange) return;
		onClick(annotation.id);
		onTextEditStart?.();
		setEditingId(annotation.id);
	};

	useEffect(() => {
		if (!isEditing) {
			setEditingId(null);
			return;
		}
		textInputRef.current?.focus();
		textInputRef.current?.select();
	}, [isEditing]);

	const textStyle: CSSProperties = {
		color: annotation.style.color,
		backgroundColor: annotation.style.backgroundColor,
		fontSize: `${annotation.style.fontSize * sizeScale}px`,
		fontFamily: annotation.style.fontFamily,
		fontWeight: annotation.style.fontWeight,
		fontStyle: annotation.style.fontStyle,
		textDecoration: annotation.style.textDecoration,
		textAlign: annotation.style.textAlign,
		wordBreak: "break-word",
		whiteSpace: "pre-wrap",
		boxDecorationBreak: "clone",
		WebkitBoxDecorationBreak: "clone",
		padding: "0.1em 0.2em",
		borderRadius: getSquircleCssRadius(4 * sizeScale),
		lineHeight: "1.4",
	};

	const renderArrow = () => {
		const direction = annotation.figureData?.arrowDirection || "right";
		const color = annotation.figureData?.color || "#2563EB";
		const strokeWidth = annotation.figureData?.strokeWidth || 4;

		const ArrowComponent = getArrowComponent(direction);
		return <ArrowComponent color={color} strokeWidth={strokeWidth} />;
	};

	const renderContent = () => {
		switch (annotation.type) {
			case "shortcut":
				return (
					<ShortcutCaps
						content={annotation.content}
						shortcutStyle={annotation.shortcutStyle}
					/>
				);
			case "text":
				return (
					<div
						className="w-full min-h-full flex items-center"
						style={{
							justifyContent:
								annotation.style.textAlign === "left"
									? "flex-start"
									: annotation.style.textAlign === "right"
										? "flex-end"
										: "center",
							padding: `${8 * sizeScale}px`,
						}}
					>
						{isEditing ? (
							<textarea
								ref={textInputRef}
								aria-label={te("editAnnotationText", "Edit annotation text")}
								data-annotation-text-editor
								defaultValue={annotation.content}
								// Blur owns the commit, including keyboard exits. The DOM holds the
								// draft so composition, selection and native undo survive frame updates.
								onBlur={(event) => {
									const draft = event.currentTarget.value;
									setEditingId(null);
									if (draft === annotation.content) return;
									if (!draft.trim() && onDelete) onDelete(annotation.id);
									else onContentChange?.(annotation.id, draft);
								}}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={(event) => event.stopPropagation()}
								onKeyDown={(event) => {
									event.stopPropagation();
									if (event.nativeEvent.isComposing) return;
									if (
										event.key === "Escape" ||
										(event.key === "Enter" && (event.ctrlKey || event.metaKey))
									) {
										event.preventDefault();
										event.currentTarget.blur();
										rndRef.current?.getSelfElement()?.focus();
									}
								}}
								style={{
									...textStyle,
									width: "100%",
									minHeight: Math.max(
										annotation.style.fontSize * sizeScale * 1.6,
										height - 16 * sizeScale,
									),
									fieldSizing: "content",
									resize: "none",
									border: 0,
									outline: "none",
									overflow: "auto",
									cursor: "text",
								}}
							/>
						) : (
							<span data-annotation-text style={{ ...textStyle, maxWidth: "100%" }}>
								{annotation.content}
							</span>
						)}
					</div>
				);

			case "image":
				if (annotation.content && annotation.content.startsWith("data:image")) {
					return (
						<img
							src={annotation.content}
							alt={te("annotation", "Annotation")}
							className="w-full h-full object-contain"
							draggable={false}
						/>
					);
				}
				return (
					<div className="w-full h-full flex items-center justify-center text-muted-foreground text-sm">
						{te("noImage", "No image")}
					</div>
				);

			case "figure":
				if (!annotation.figureData) {
					return (
						<div className="w-full h-full flex items-center justify-center text-muted-foreground text-sm">
							{te("noArrowData", "No arrow data")}
						</div>
					);
				}

				return (
					<div
						className="w-full h-full flex items-center justify-center"
						style={{ padding: `${8 * sizeScale}px` }}
					>
						{renderArrow()}
					</div>
				);

			case "spotlight":
				// The dimming itself is drawn by SpotlightMaskOverlay; this box only
				// provides the drag and resize handles.
				return (
					<div
						className={cn(
							"h-full w-full",
							annotation.disabled && "border border-dashed border-white/60",
						)}
						style={{
							borderRadius: `${SPOTLIGHT_CORNER_RADIUS * sizeScale}px`,
						}}
					/>
				);

			case "blur": {
				// The source compositor already applies the effect; this overlay is for editing.
				if (annotation.maskGroup?.scanCrop)
					return <div data-blur-redaction className="h-full w-full" />;
				const currentBlurStrength = annotation.blurIntensity ?? BLUR_ANNOTATION_STRENGTH;
				const blurPx = currentBlurStrength * sizeScale;
				// The preview frame is already pixelated at the source; a backdrop blur
				// on top would soften the blocks the export keeps sharp.
				const blurStyle =
					annotation.blurMode === "pixelate" || isOpaqueHexColor(annotation.blurColor)
						? "none"
						: `blur(${blurPx}px)`;
				return (
					<div
						data-blur-redaction
						className="h-full w-full bg-slate-400/10"
						style={{
							backdropFilter: blurStyle,
							WebkitBackdropFilter: blurStyle,
							backgroundColor: annotation.blurColor || "transparent",
							borderRadius: 0,
						}}
					/>
				);
			}

			default:
				return null;
		}
	};

	const cursorAnchored = annotation.type !== "blur" && annotation.motion?.anchor === "cursor";
	const hidden = pose?.opacity === 0 && !isSelected;
	return (
		<Rnd
			ref={rndRef}
			tabIndex={hidden ? -1 : 0}
			aria-label={
				annotation.type === "text"
					? te("textAnnotation", "Text annotation")
					: te("annotation", "Annotation")
			}
			onDoubleClick={beginTextEdit}
			disableDragging={isEditing || cursorAnchored}
			cancel="textarea"
			data-annotation-id={annotation.id}
			position={{ x, y }}
			size={{ width, height }}
			minWidth={Math.max(1, geometry.unitX)}
			minHeight={Math.max(1, geometry.unitY)}
			scale={interactionScale}
			onDragStart={(_, data) => {
				gesture.current = snapshot;
				dragOrigin.current = { x: data.x, y: data.y };
				onClick(annotation.id);
			}}
			onDragStop={(_, data) => {
				const dx = data.x - dragOrigin.current.x;
				const dy = data.y - dragOrigin.current.y;
				if (Math.hypot(dx, dy) * interactionScale < 2) {
					rndRef.current?.updatePosition({ x, y });
					return;
				}
				gesture.current.onPositionChange(
					annotation.id,
					gesture.current.geometry.move(dx, dy),
				);
			}}
			onResizeStart={() => {
				gesture.current = snapshot;
				// re-resizable retains the previous delta when a handle is clicked without moving.
				resizeDelta.current = { width: 0, height: 0 };
				onClick(annotation.id);
			}}
			onResize={(_, _direction, _element, delta) => {
				resizeDelta.current = delta;
			}}
			onResizeStop={(_, corner) => {
				const delta = resizeDelta.current;
				if (!delta.width && !delta.height) return;
				const { geometry, onBoundsChange, onPositionChange, onSizeChange } =
					gesture.current;
				const bounds = geometry.resize(corner, delta);
				if (onBoundsChange) onBoundsChange(annotation.id, bounds);
				else {
					onPositionChange(annotation.id, bounds.position);
					onSizeChange(annotation.id, bounds.size);
				}
			}}
			onClick={() => {
				// A draggable item was already selected at pointer-down.
				if (cursorAnchored) onClick(annotation.id);
			}}
			onKeyDown={(event: React.KeyboardEvent) => {
				if (
					event.key !== "Enter" ||
					isEditing ||
					annotation.type !== "text" ||
					!onContentChange
				)
					return;
				event.preventDefault();
				event.stopPropagation();
				beginTextEdit();
			}}
			bounds="parent"
			className={isEditing ? "cursor-text transition-none" : "cursor-move transition-none"}
			style={{
				zIndex: isSelectedBoost ? zIndex + 1000 : zIndex,
				pointerEvents: hidden ? "none" : "auto",
				// Keep selection outside the recorded pixels, including opaque masks.
				outline: isSelected ? "2px solid var(--accent)" : "none",
				outlineOffset: 1,
			}}
			enableResizing={{
				topLeft: isSelected && !isEditing,
				topRight: isSelected && !isEditing,
				bottomLeft: isSelected && !isEditing,
				bottomRight: isSelected && !isEditing,
				top: false,
				right: false,
				bottom: false,
				left: false,
			}}
			resizeHandleComponent={{
				topLeft: resizeHandle("top-left"),
				topRight: resizeHandle("top-right"),
				bottomLeft: resizeHandle("bottom-left"),
				bottomRight: resizeHandle("bottom-right"),
			}}
			resizeHandleStyles={{
				topLeft: { ...handleStyle, left: -11, top: -11 },
				topRight: { ...handleStyle, right: -11, top: -11 },
				bottomLeft: { ...handleStyle, left: -11, bottom: -11 },
				bottomRight: { ...handleStyle, right: -11, bottom: -11 },
			}}
		>
			<div
				style={
					pose
						? {
								opacity: pose.opacity,
								filter:
									annotation.type === "shortcut" && pose.opacity < 1
										? "blur(" + shortcutBlurPx(pose.opacity, height) + "px)"
										: undefined,
								transform:
									"rotate(" + pose.rotation + "deg) scale(" + pose.scale + ")",
							}
						: undefined
				}
				className={cn("h-full w-full", annotation.type !== "blur" && "rounded-lg")}
			>
				{renderContent()}
			</div>
		</Rnd>
	);
}
