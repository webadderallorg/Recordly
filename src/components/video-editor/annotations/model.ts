import type { ShortcutStyle } from "@/components/video-editor/types";
import { normalizeAnnotationMotion } from "../annotationMotion";
import {
	type AnnotationRegion,
	type AnnotationType,
	BLUR_ANNOTATION_STRENGTH,
	clampSpotlightOpacity,
	DEFAULT_ANNOTATION_POSITION,
	DEFAULT_ANNOTATION_SIZE,
	DEFAULT_ANNOTATION_STYLE,
	DEFAULT_FIGURE_DATA,
	DEFAULT_SPOTLIGHT_OPACITY,
} from "../types";
import { shortcutBounds } from "./shortcuts";
import { advanceMaskClock, readMaskGroup, readMaskTrack } from "./tracking";

type Input = Partial<AnnotationRegion> & Pick<AnnotationRegion, "id">;
export type Bounds = Pick<AnnotationRegion, "position" | "size">;
const finite = (n: number | undefined, fallback: number) =>
	typeof n === "number" && Number.isFinite(n) ? n : fallback;
const dimension = (n: number | undefined, fallback: number) =>
	Math.min(10000, Math.max(1, finite(n, fallback)));
const stringValue = (value: unknown) => (typeof value === "string" ? value : undefined);
const track = (n: number | undefined) => Math.max(0, Math.floor(finite(n, 0)));
function readMotion(input: Input) {
	const m = input.motion;
	if (
		input.type === "shortcut" &&
		m &&
		typeof m === "object" &&
		"preset" in m &&
		m.preset === "shortcut"
	) {
		const rate = finite(m.playbackRate, 1);
		return {
			preset: "shortcut",
			anchor: "overlay",
			trigger: "start",
			offsetMs: Math.max(0, finite(m.offsetMs, 0)),
			playbackRate: rate > 0 && rate <= 1e6 ? rate : 1,
		} as const;
	}
	return normalizeAnnotationMotion(m);
}
const strength = (n: number | undefined) =>
	Math.min(100, Math.max(1, finite(n, BLUR_ANNOTATION_STRENGTH)));

// The project format uses content for the visible payload. Only retain inactive
// drafts separately so a large image isn't written twice per history snapshot.
export function createAnnotation(input: Input, index = 0): AnnotationRegion {
	const type =
		input.type === "shortcut" ||
		input.type === "image" ||
		input.type === "figure" ||
		input.type === "blur" ||
		input.type === "spotlight"
			? input.type
			: "text";
	const defaults =
		type === "shortcut"
			? shortcutBounds
			: { position: DEFAULT_ANNOTATION_POSITION, size: DEFAULT_ANNOTATION_SIZE };
	const start = Math.round(finite(input.startMs, 0));
	const end = Math.round(finite(input.endMs, start + 1000));
	const startMs = Math.max(0, Math.min(start, end));
	const text = stringValue(input.textContent);
	const image = stringValue(input.imageContent);
	const maskGroup =
		type === "blur" && input.maskGroup ? readMaskGroup(input.maskGroup) : undefined;
	const maskTrack =
		type === "blur" && !maskGroup && input.maskTrack
			? readMaskTrack(input.maskTrack)
			: undefined;
	const style = { ...DEFAULT_ANNOTATION_STYLE, ...input.style };
	if (!Number.isFinite(style.fontSize) || style.fontSize <= 0)
		style.fontSize = DEFAULT_ANNOTATION_STYLE.fontSize;
	return {
		id: input.id,
		...(maskGroup ? { maskGroup } : {}),
		...(maskTrack ? { maskTrack } : {}),
		startMs,
		endMs: Math.max(startMs + 1, end),
		type,
		...(type === "shortcut"
			? {
					shortcutStyle:
						input.shortcutStyle === "raised" || input.shortcutStyle === "flat"
							? input.shortcutStyle
							: ("keyboard" as const),
				}
			: {}),
		content:
			type === "shortcut"
				? (stringValue(input.content) ?? "").slice(0, 80)
				: type === "text"
					? (stringValue(input.content) ?? text ?? "")
					: type === "image"
						? (stringValue(input.content) ?? image ?? "")
						: "",
		...(type !== "text" && text !== undefined ? { textContent: text } : {}),
		...(type !== "image" && image !== undefined ? { imageContent: image } : {}),
		position: {
			x: finite(input.position?.x, defaults.position.x),
			y: finite(input.position?.y, defaults.position.y),
		},
		size: {
			width: dimension(input.size?.width, defaults.size.width),
			height: dimension(input.size?.height, defaults.size.height),
		},
		style,
		trackIndex: track(input.trackIndex),
		zIndex: finite(input.zIndex, index + 1),
		...(type === "spotlight"
			? {
					spotlightOpacity: clampSpotlightOpacity(
						input.spotlightOpacity ?? DEFAULT_SPOTLIGHT_OPACITY,
					),
					...(input.disabled === true ? { disabled: true } : {}),
				}
			: {}),
		...(input.figureData || type === "figure"
			? { figureData: { ...DEFAULT_FIGURE_DATA, ...input.figureData } }
			: {}),
		...(type === "blur" || input.blurIntensity !== undefined
			? { blurIntensity: strength(input.blurIntensity) }
			: {}),
		...(typeof input.blurColor === "string" ? { blurColor: input.blurColor } : {}),
		...(input.blurMode === "pixelate" ? { blurMode: "pixelate" } : {}),
		...(type !== "blur" && type !== "spotlight" && input.motion
			? { motion: readMotion(input) }
			: {}),
	};
}

export function readAnnotations(input: readonly Input[] | undefined): AnnotationRegion[] {
	if (!Array.isArray(input)) return [];
	const valid = input.filter((r) => r && typeof r.id === "string");
	const reserved = new Set(valid.map((r) => r.id));
	const used = new Set<string>();
	let counter = 1;
	return valid.map((r, index) => {
		let id = r.id;
		if (!id || used.has(id)) {
			do {
				id = "annotation-" + counter++;
			} while (reserved.has(id));
		}
		used.add(id);
		return createAnnotation({ ...r, id }, index);
	});
}

export function nextAnnotationLayer(regions: readonly AnnotationRegion[]) {
	return regions.reduce((max, r) => Math.max(max, r.zIndex, (r.trackIndex ?? 0) + 1), 0);
}

export type AnnotationEdit =
	| { op: "shortcutStyle"; style: ShortcutStyle }
	| { op: "type"; type: AnnotationType; placeholder: string }
	| { op: "span"; start: number; end: number; trackIndex?: number }
	| { op: "content"; content: string; target?: "text" | "image" }
	| { op: "style"; style: Partial<AnnotationRegion["style"]> }
	| { op: "bounds"; bounds: Partial<Bounds>; areaIndex?: number }
	| { op: "figure"; data: NonNullable<AnnotationRegion["figureData"]> }
	| {
			op: "mask";
			settings: Partial<Pick<AnnotationRegion, "blurColor" | "blurMode" | "blurIntensity">>;
	  }
	| { op: "spotlight-opacity"; value: number }
	| { op: "spotlight-disabled"; disabled: boolean }
	| { op: "motion"; motion: AnnotationRegion["motion"] };

function editRegion(r: AnnotationRegion, edit: AnnotationEdit): AnnotationRegion {
	switch (edit.op) {
		case "shortcutStyle":
			return r.type === "shortcut" ? { ...r, shortcutStyle: edit.style } : r;
		case "type": {
			if (r.type === "shortcut" || edit.type === "shortcut") return r;
			if (r.type === edit.type || r.maskGroup) return r;
			const textContent = r.type === "text" ? r.content : r.textContent;
			const imageContent = r.type === "image" ? r.content : r.imageContent;
			return createAnnotation({
				...r,
				type: edit.type,
				textContent,
				imageContent,
				content:
					edit.type === "text"
						? (textContent ?? edit.placeholder)
						: edit.type === "image"
							? (imageContent ?? "")
							: "",
			});
		}
		case "content": {
			if (r.type === "shortcut") return { ...r, content: edit.content.slice(0, 80) };
			const target = edit.target ?? r.type;
			if (target !== "text" && target !== "image") return r;
			if (target !== r.type)
				return { ...r, [target === "text" ? "textContent" : "imageContent"]: edit.content };
			return r.content === edit.content ? r : { ...r, content: edit.content };
		}
		case "span": {
			const startMs = Math.max(0, Math.round(edit.start)),
				endMs = Math.round(edit.end);
			if (!Number.isFinite(edit.start) || !Number.isFinite(endMs) || endMs <= startMs)
				return r;
			const trackIndex = Number.isFinite(edit.trackIndex)
				? track(edit.trackIndex)
				: r.trackIndex;
			if (startMs === r.startMs && endMs === r.endMs && trackIndex === r.trackIndex) return r;
			// Trimming the leading edge keeps masks aligned with the same source frames.
			const elapsed = endMs === r.endMs ? startMs - r.startMs : 0;
			return {
				...r,
				startMs,
				endMs,
				trackIndex,
				...(elapsed && r.maskTrack
					? { maskTrack: advanceMaskClock(r.maskTrack, elapsed) }
					: {}),
				...(elapsed && r.maskGroup
					? { maskGroup: advanceMaskClock(r.maskGroup, elapsed) }
					: {}),
			};
		}
		case "bounds": {
			const area =
				edit.areaIndex === undefined ? undefined : r.maskGroup?.areas[edit.areaIndex];
			if ((r.maskGroup || edit.areaIndex !== undefined) && !area) return r;
			const { position = (area ?? r).position, size = (area ?? r).size } = edit.bounds;
			if (
				![position.x, position.y, size.width, size.height].every(Number.isFinite) ||
				size.width <= 0 ||
				size.height <= 0
			)
				return r;
			if (r.maskGroup && area && edit.areaIndex !== undefined) {
				const areas = r.maskGroup.areas.slice();
				areas[edit.areaIndex] = { ...area, position, size };
				return { ...r, maskGroup: { ...r.maskGroup, areas } };
			}
			return { ...r, position, size };
		}
		case "style": {
			const style = { ...r.style, ...edit.style };
			if (!Number.isFinite(style.fontSize) || style.fontSize <= 0) return r;
			const scale =
				r.type === "text" && r.style.fontSize > 0 ? style.fontSize / r.style.fontSize : 1;
			if (scale === 1) return { ...r, style };
			// Preserve the top edge and horizontal centre as the text grows.
			const width = dimension(r.size.width * scale, r.size.width);
			return {
				...r,
				style,
				size: { width, height: dimension(r.size.height * scale, r.size.height) },
				position: { x: r.position.x + (r.size.width - width) / 2, y: r.position.y },
			};
		}
		case "figure":
			return r.type === "figure" ? { ...r, figureData: edit.data } : r;
		case "mask":
			return r.type === "blur"
				? {
						...r,
						...edit.settings,
						blurIntensity: strength(edit.settings.blurIntensity ?? r.blurIntensity),
					}
				: r;
		case "spotlight-opacity":
			return r.type === "spotlight"
				? { ...r, spotlightOpacity: clampSpotlightOpacity(edit.value) }
				: r;
		case "spotlight-disabled":
			return r.type === "spotlight" ? { ...r, disabled: edit.disabled } : r;
		case "motion":
			return r.type === "blur" || r.type === "spotlight" ? r : { ...r, motion: edit.motion };
	}
}

export type AnnotationCommand =
	| { op: "insert"; regions: AnnotationRegion[] }
	| { op: "delete"; id: string }
	| { op: "all-spotlight-opacity"; value: number }
	| { op: "clear-masks" }
	| { op: "edit"; id: string; edit: AnnotationEdit };
export function applyAnnotationCommand(
	regions: AnnotationRegion[],
	command: AnnotationCommand,
): AnnotationRegion[] {
	if (command.op === "insert") {
		if (!command.regions.length) return regions;
		const ids = new Set(regions.map((r) => r.id));
		for (const { id } of command.regions) {
			if (!id || ids.has(id)) throw new Error("Duplicate or empty annotation ID");
			ids.add(id);
		}
		return [...regions, ...command.regions];
	}
	if (command.op === "all-spotlight-opacity") {
		const spotlightOpacity = clampSpotlightOpacity(command.value);
		return regions.map((r) => (r.type === "spotlight" ? { ...r, spotlightOpacity } : r));
	}
	if (command.op === "clear-masks") {
		const kept = regions.filter((r) => r.type !== "blur");
		return kept.length === regions.length ? regions : kept;
	}
	const index = regions.findIndex((r) => r.id === command.id);
	if (index < 0) return regions;
	if (command.op === "delete") return regions.filter((_, i) => i !== index);
	const updated = editRegion(regions[index], command.edit);
	if (updated === regions[index]) return regions;
	const next = regions.slice();
	next[index] = updated;
	return next;
}

// Batch and interactive automation must agree on layer order and reject a
// conflicting batch before applying any of it.
export function appendOverlays(
	regions: AnnotationRegion[],
	inputs: AnnotationRegion[],
	endMs: number,
) {
	if (
		!inputs.length ||
		inputs.some(
			(r) =>
				!r ||
				!Number.isFinite(r.startMs) ||
				!Number.isFinite(r.endMs) ||
				r.startMs < 0 ||
				r.endMs > endMs ||
				r.startMs >= r.endMs,
		)
	)
		throw new Error("Invalid overlay interval.");
	const layer = nextAnnotationLayer(regions);
	const added = inputs.map((input, index) =>
		createAnnotation({ ...input, zIndex: layer + index + 1, trackIndex: layer + index }),
	);
	return applyAnnotationCommand(regions, { op: "insert", regions: added });
}
