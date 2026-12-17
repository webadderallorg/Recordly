import { flushSync } from "react-dom";
import { packClipSequence, rippleRegionAnchors, rippleRegions } from "../clipSequence";
import type { EditorHistorySnapshot } from "../editorHistory";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import {
	type AnnotationRegion,
	type ArrowDirection,
	type AudioRegion,
	type CropRegion,
	DEFAULT_ANNOTATION_STYLE,
	DEFAULT_WEBCAM_OVERLAY,
	getClipSourceEndMs,
	getClipSourceStartMs,
	sortClipRegions,
	type WebcamShape,
	type ZoomRegion,
} from "../types";
import { supportsPreviewPlaybackRate } from "../videoPlayback/playbackRate";
import type { RetakeRange, SequenceSnapshot } from "./agentBatchRetake";
import type { useTimelineEditingController } from "./useTimelineEditingController";

type Span = { startMs: number; endMs: number };
type Area = Span & CropRegion;
type Zoom = Pick<ZoomRegion, "startMs" | "endMs" | "depth" | "focus" | "mode">;
type Audio = Pick<AudioRegion, "startMs" | "endMs" | "sourceStartMs" | "volume" | "normalize">;
export type AgentTimelineEdit = { action: "timeline"; mediaPath?: string } & (
	| { op: "insert_video"; index?: number; mediaPath: string }
	| { op: "merge"; ids: string[] }
	| { op: "reorder"; id: string; index: number }
	| { op: "speed"; id: string; speed: number }
	| { op: "duplicate"; id: string }
	| {
			op: "clip_volume";
			id: string;
			track: "mixed" | "system" | "mic";
			volume: number;
			normalize: boolean;
	  }
	| ({ op: "add_zoom" } & Zoom)
	| ({ op: "edit_zoom"; id: string } & Partial<Zoom>)
	| { op: "delete_zoom"; id: string }
	| ({ op: "crop" } & CropRegion)
	| {
			op: "webcam";
			enabled: boolean;
			position?: { x: number; y: number };
			size?: number;
			shape?: WebcamShape;
			mirror?: boolean;
			loop?: boolean;
	  }
	| ({ op: "blur"; strength: number } & Area)
	| ({ op: "redact"; color: string } & Area)
	| ({ op: "arrow"; color: string; direction: ArrowDirection; strokeWidth: number } & Area)
	| ({ op: "add_audio"; mediaPath: string } & Audio)
	| ({ op: "edit_audio"; id: string } & Partial<Audio>)
	| { op: "delete_audio"; id: string }
);

export interface TimelineInput {
	t: ReturnType<typeof useTimelineState>;
	editing: ReturnType<typeof useTimelineEditingController>;
	motion: ReturnType<typeof useAppearanceState>;
	nextLayer: { current: number };
	addVideo: (
		path: string,
		index?: number,
		stillCurrent?: () => boolean,
		retake?: RetakeRange,
	) => Promise<string | undefined>;
	stillCurrent: () => boolean;
}

export function inspectAgentTimeline(t: TimelineInput["t"], motion: TimelineInput["motion"]) {
	const { sourcePath, ...webcam } = motion.webcam;
	return {
		audio: t.audioRegions.map(({ audioPath: _, ...region }) => region),
		sourceAudio: t.sourceAudioTrackSettingsByClip,
		defaultSourceAudio: t.defaultSourceAudioTrackSettings,
		webcam: { ...webcam, attached: Boolean(sourcePath) },
		crop: motion.cropRegion,
	};
}

function validBox({ x, y, width, height }: CropRegion, limit: number) {
	return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= limit && y + height <= limit;
}

export type Draft = SequenceSnapshot &
	Pick<EditorHistorySnapshot, "defaultSourceAudioTrackSettings">;
export type PlannedEdit = Exclude<
	AgentTimelineEdit,
	{ op: "insert_video" | "merge" | "reorder" | "crop" | "webcam" }
>;

export function commitDraft({ t, nextLayer }: TimelineInput, draft: Draft) {
	const {
		clipRegions,
		zoomRegions,
		annotationRegions,
		audioRegions,
		sourceAudioTrackSettingsByClip,
	} = draft;
	flushSync(() => {
		if (t.clipRegions !== clipRegions) t.setClipRegions(clipRegions);
		if (t.zoomRegions !== zoomRegions) t.setZoomRegions(zoomRegions);
		if (t.annotationRegions !== annotationRegions) {
			t.setAnnotationRegions(annotationRegions);
			nextLayer.current = annotationRegions.reduce(
				(max, a) => Math.max(max, a.zIndex + 1),
				nextLayer.current,
			);
		}
		if (t.audioRegions !== audioRegions) t.setAudioRegions(audioRegions);
		if (t.sourceAudioTrackSettingsByClip !== sourceAudioTrackSettingsByClip)
			t.setSourceAudioTrackSettingsByClip(sourceAudioTrackSettingsByClip);
		if (t.selectedClipId && !clipRegions.some((c) => c.id === t.selectedClipId))
			t.setSelectedClipId(null);
		if (t.selectedZoomId && !zoomRegions.some((c) => c.id === t.selectedZoomId))
			t.setSelectedZoomId(null);
		if (
			t.selectedAnnotationId &&
			!annotationRegions.some((c) => c.id === t.selectedAnnotationId)
		)
			t.setSelectedAnnotationId(null);
		if (t.selectedAudioId && !audioRegions.some((c) => c.id === t.selectedAudioId))
			t.setSelectedAudioId(null);
	});
}

export function agentTimeline(input: TimelineInput, e: AgentTimelineEdit) {
	const { t, editing, motion, addVideo, stillCurrent } = input;
	const clips = sortClipRegions(t.clipRegions);
	const apply = (run: () => void, id?: string) => {
		flushSync(run);
		return { applied: e.op, id };
	};
	switch (e.op) {
		case "insert_video":
			if (e.index !== undefined && (e.index < 0 || e.index > clips.length))
				return { error: "Invalid insertion index." };
			return addVideo(e.mediaPath, e.index, stillCurrent).then((id) =>
				id
					? { applied: e.op, id }
					: { error: "Import cancelled, failed or superseded. Inspect the project." },
			);
		case "merge":
			if (!editing.clipCommands.canMergeClips(e.ids))
				return { error: "Select adjacent, compatible portions of the same recording." };
			return apply(() => editing.clipCommands.handleClipMerge(e.ids));
		case "reorder": {
			const clip = clips.find((c) => c.id === e.id);
			if (!clip || e.index < 0 || e.index >= clips.length)
				return { error: "Invalid clip or index." };
			return apply(
				() =>
					editing.clipCommands.handleClipSpanChange(e.id, {
						start: clip.startMs,
						end: clip.endMs,
						sequenceIndex: e.index,
					}),
				e.id,
			);
		}
		case "crop": {
			if (!validBox(e, 1)) return { error: "Crop outside the frame." };
			const { x, y, width, height } = e;
			return apply(() => motion.setCropRegion({ x, y, width, height }));
		}
		case "webcam": {
			const prev = e.mediaPath ? DEFAULT_WEBCAM_OVERLAY : motion.webcam;
			const sourcePath = e.mediaPath ?? prev.sourcePath;
			if (e.enabled && !sourcePath) return { error: "Attach a webcam video first." };
			return apply(() =>
				motion.setWebcam({
					...prev,
					sourcePath,
					enabled: e.enabled,
					shape: e.shape ?? prev.shape,
					mirror: e.mirror ?? prev.mirror,
					loop: e.loop ?? prev.loop,
					...(e.position
						? {
								positionPreset: "custom",
								positionX: e.position.x,
								positionY: e.position.y,
							}
						: {}),
					...(e.size ? { size: e.size, width: e.size, height: e.size } : {}),
				}),
			);
		}

		default: {
			const draft = { ...t };
			const result = planStep(draft, editing, e);
			if (!("error" in result)) commitDraft(input, draft);
			return result;
		}
	}
}

// Every change here replaces an array or record on a private draft. Only the
// final successful plan can reach React and the editor history observer.
export function planStep(t: Draft, editing: TimelineInput["editing"], e: PlannedEdit) {
	const clips = sortClipRegions(t.clipRegions);
	const end = clips[clips.length - 1]?.endMs ?? 0;
	const applied = (id: string) => ({ applied: e.op, id });
	const validTime = (start: number, stop: number) => 0 <= start && start < stop && stop <= end;
	if (
		"startMs" in e &&
		e.op !== "edit_audio" &&
		e.op !== "edit_zoom" &&
		!validTime(e.startMs, e.endMs)
	)
		return { error: "Keep the region inside the timeline." };
	switch (e.op) {
		case "speed":
		case "duplicate":
		case "clip_volume": {
			const clip = clips.find((c) => c.id === e.id);
			if (!clip) return { error: "Unknown clip." };
			const settings = t.sourceAudioTrackSettingsByClip[clip.id];
			if (e.op === "clip_volume") {
				const tracks = editing.audio.sourceAudioTrackMeta;
				if (tracks.length && !tracks.some((track) => track.id === e.track))
					return {
						error:
							"Choose a source track from " +
							tracks.map((track) => track.id).join(", "),
					};
				t.sourceAudioTrackSettingsByClip = {
					...t.sourceAudioTrackSettingsByClip,
					[clip.id]: {
						...t.defaultSourceAudioTrackSettings,
						...settings,
						[e.track]: { volume: e.volume, normalize: e.normalize },
					},
				};
				return applied(clip.id);
			}
			const sequence = [...clips];
			const sourceStartMs = getClipSourceStartMs(clip);
			const at = clips.indexOf(clip);
			if (e.op === "speed") {
				if (!supportsPreviewPlaybackRate(e.speed))
					return { error: "This playback speed is unsupported." };
				const sourceEndMs = getClipSourceEndMs(clip);
				sequence[at] = {
					sourceEndMs,
					...clip,
					sourceStartMs,
					speed: e.speed,
					endMs:
						clip.startMs +
						Math.max(1, Math.round((sourceEndMs - sourceStartMs) / e.speed)),
				};
			} else {
				sequence.splice(at + 1, 0, {
					...clip,
					id: "clip-" + crypto.randomUUID(),
					sourceStartMs,
				});
			}
			const next = packClipSequence(sequence);
			const copy = e.op === "duplicate" ? next[at + 1] : undefined;
			// Preserve masks on duplicated footage, including only the portion covered
			// by the source clip. A separately imported soundtrack stays independent.
			function effects<T extends ZoomRegion | AnnotationRegion>(
				regions: T[],
				prefix: string,
			) {
				const result = rippleRegions(regions, clips, next);
				if (copy) {
					const original = clips[at];
					const copied = rippleRegions(
						regions,
						[original],
						[{ ...copy, id: original.id }],
					);
					for (const item of copied)
						result.push({ ...item, id: prefix + crypto.randomUUID() });
				}
				return result.sort((a, b) => a.startMs - b.startMs);
			}
			t.clipRegions = next;
			t.zoomRegions = effects(t.zoomRegions, "zoom-");
			t.annotationRegions = effects(t.annotationRegions, "annotation-");
			t.audioRegions = rippleRegionAnchors(t.audioRegions, clips, next);
			if (copy && settings)
				t.sourceAudioTrackSettingsByClip = {
					...t.sourceAudioTrackSettingsByClip,
					[copy.id]: { ...settings },
				};
			return applied(copy?.id ?? clip.id);
		}
		case "delete_zoom":
		case "edit_zoom":
		case "add_zoom": {
			if (e.op !== "add_zoom" && !t.zoomRegions.some((z) => z.id === e.id))
				return { error: "Unknown zoom." };
			if (e.op === "delete_zoom") {
				t.zoomRegions = t.zoomRegions.filter((z) => z.id !== e.id);
				return applied(e.id);
			}
			const id = e.op === "add_zoom" ? "zoom-" + crypto.randomUUID() : e.id;
			const regions = t.zoomRegions.filter((z) => z.id !== id);
			const old = t.zoomRegions.find((z) => z.id === id);
			const startMs = e.startMs ?? old?.startMs;
			const endMs = e.endMs ?? old?.endMs;
			const depth = e.depth ?? old?.depth;
			const focus = e.focus ?? old?.focus;
			const mode = e.mode ?? old?.mode;
			if (
				startMs === undefined ||
				endMs === undefined ||
				!depth ||
				!focus ||
				!validTime(startMs, endMs)
			)
				return { error: "Invalid zoom region." };
			if (regions.some((z) => z.startMs < endMs && startMs < z.endMs))
				return { error: "Zooms cannot overlap." };

			regions.push({
				id,
				startMs,
				endMs,
				depth,
				focus,
				mode,
				focusSpace: e.focus ? "viewport" : old?.focusSpace,
			});
			t.zoomRegions = regions.sort((a, b) => a.startMs - b.startMs);
			return applied(id);
		}
		case "arrow":
		case "blur":
		case "redact": {
			if (!validBox(e, 100)) return { error: "Overlay outside the frame." };
			const { startMs, endMs, x, y, width, height } = e;
			const layer = t.annotationRegions.reduce(
				(max, r) => Math.max(max, r.zIndex, (r.trackIndex ?? 0) + 1),
				0,
			);
			const id = "annotation-" + crypto.randomUUID();
			const region: AnnotationRegion = {
				id,
				startMs,
				endMs,
				content: "",
				position: { x, y },
				size: { width, height },
				style: { ...DEFAULT_ANNOTATION_STYLE },
				trackIndex: layer,
				zIndex: layer + 1,
				...(e.op === "arrow"
					? {
							type: "figure",
							figureData: {
								arrowDirection: e.direction,
								color: e.color,
								strokeWidth: e.strokeWidth,
							},
						}
					: {
							type: "blur",
							blurColor: e.op === "redact" ? e.color : "transparent",
							blurIntensity: e.op === "blur" ? e.strength : 100,
						}),
			};
			t.annotationRegions = [...t.annotationRegions, region];
			return applied(id);
		}
		case "add_audio":
		case "edit_audio":
		case "delete_audio": {
			const old =
				e.op !== "add_audio" ? t.audioRegions.find((a) => a.id === e.id) : undefined;
			if (e.op !== "add_audio" && !old) return { error: "Unknown audio region." };
			if (e.op === "delete_audio") {
				t.audioRegions = t.audioRegions.filter((a) => a.id !== e.id);
				return applied(e.id);
			}
			const startMs = e.startMs ?? old?.startMs;
			const endMs = e.endMs ?? old?.endMs;
			if (startMs === undefined || endMs === undefined || !validTime(startMs, endMs))
				return { error: "Invalid audio interval." };
			const volume = e.volume ?? old?.volume ?? 1;
			const normalize = e.normalize ?? old?.normalize;
			const sourceStartMs = e.sourceStartMs ?? old?.sourceStartMs;
			const audioPath = old?.audioPath ?? e.mediaPath;
			if (!audioPath) return { error: "Missing audio source." };
			const id = old?.id ?? "audio-" + crypto.randomUUID();
			const trackIndex = old
				? (old.trackIndex ?? 0)
				: t.audioRegions.reduce((max, a) => Math.max(max, (a.trackIndex ?? 0) + 1), 0);
			const region = {
				id,
				trackIndex,
				audioPath,
				startMs,
				endMs,
				volume,
				normalize,
				sourceStartMs,
			};
			t.audioRegions = [...t.audioRegions.filter((a) => a !== old), region];
			return applied(id);
		}
		default:
			return { error: "Unknown timeline operation." };
	}
}
