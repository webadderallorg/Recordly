import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback } from "react";
import { toast } from "@/components/ui/toast";
import type { SourceAudioTrackSettings } from "../audio/audioTypes";
import {
	type ClipFreezeFrameBlockReason,
	getRightClipFreezeFramesAfterSplit,
	planAddClipFreezeFrame,
	planClipFreezeFrameDurationChange,
	planRemoveClipFreezeFrame,
} from "../clipFreezeFrames";
import { planClipMerge } from "../clipMerge";
import {
	packClipSequence,
	reorderClipSequence,
	rippleRegionAnchors,
	rippleRegions,
} from "../clipSequence";
import { changeClipSpan, changeClipSpeed, hasSourceFootage } from "../clipSpanChange";
import { planClipSplit } from "../clipSplit";
import { deriveNextId } from "../projectPersistence";
import type { ClipSequenceSpan } from "../timeline/core/timelineTypes";
import type {
	AnnotationRegion,
	AudioRegion,
	ClipRegion,
	EditorEffectSection,
	ZoomRegion,
} from "../types";
import { DEFAULT_FREEZE_FRAME_DURATION_MS } from "../types";
import { supportsPreviewPlaybackRate } from "../videoPlayback/playbackRate";

type Translator = (
	key: string,
	fallback?: string,
	params?: Record<string, string | number>,
) => string;

interface UseClipRegionCommandsParams {
	setAnnotationRegions: Dispatch<SetStateAction<AnnotationRegion[]>>;
	setAudioRegions: Dispatch<SetStateAction<AudioRegion[]>>;
	getSourceAudioTrackSettingsForClip: (id: string | null) => SourceAudioTrackSettings;
	sourceDurationMs: number;
	clipRegions: ClipRegion[];
	setClipRegions: Dispatch<SetStateAction<ClipRegion[]>>;
	setSourceAudioTrackSettingsByClip: Dispatch<
		SetStateAction<Record<string, SourceAudioTrackSettings>>
	>;
	zoomRegions: ZoomRegion[];
	setZoomRegions: Dispatch<SetStateAction<ZoomRegion[]>>;
	selectedClipId: string | null;
	setSelectedClipId: Dispatch<SetStateAction<string | null>>;
	setSelectedZoomId: Dispatch<SetStateAction<string | null>>;
	setSelectedAnnotationId: Dispatch<SetStateAction<string | null>>;
	setSelectedAudioId: Dispatch<SetStateAction<string | null>>;
	setSelectedCaptionId: Dispatch<SetStateAction<string | null>>;
	setActiveEffectSection: Dispatch<SetStateAction<EditorEffectSection>>;
	nextClipIdRef: MutableRefObject<number>;
	nextZoomIdRef: MutableRefObject<number>;
	t: Translator;
}

export function useClipRegionCommands({
	setAnnotationRegions,
	setAudioRegions,
	getSourceAudioTrackSettingsForClip,
	sourceDurationMs,
	clipRegions,
	setClipRegions,
	setSourceAudioTrackSettingsByClip,
	zoomRegions,
	setZoomRegions,
	selectedClipId,
	setSelectedClipId,
	setSelectedZoomId,
	setSelectedAnnotationId,
	setSelectedAudioId,
	setSelectedCaptionId,
	setActiveEffectSection,
	nextClipIdRef,
	nextZoomIdRef,
	t,
}: UseClipRegionCommandsParams) {
	const applySequence = useCallback(
		(edited: ClipRegion[], plannedZooms?: ZoomRegion[]) => {
			// Freeze plans have already resolved gaps, overlap checks and zoom timing.
			const next = plannedZooms ? edited : packClipSequence(edited);
			setClipRegions(next);
			setZoomRegions(
				plannedZooms ?? ((current) => rippleRegions(current, clipRegions, next)),
			);
			// Freeze plans move only contiguous successors. Gap anchors stay independent.
			const preserveGaps = plannedZooms !== undefined;
			setAnnotationRegions((current) =>
				rippleRegions(current, clipRegions, next, preserveGaps),
			);
			setAudioRegions((current) =>
				rippleRegionAnchors(current, clipRegions, next, preserveGaps),
			);
		},
		[clipRegions, setClipRegions, setZoomRegions, setAnnotationRegions, setAudioRegions],
	);

	const handleSelectClip = useCallback(
		(id: string | null) => {
			setSelectedClipId(id);
			if (id) {
				setActiveEffectSection("clip");
				setSelectedZoomId(null);
				setSelectedAnnotationId(null);
				setSelectedAudioId(null);
				setSelectedCaptionId(null);
			} else {
				setActiveEffectSection((section) => (section === "clip" ? "scene" : section));
			}
		},
		[
			setActiveEffectSection,
			setSelectedAnnotationId,
			setSelectedAudioId,
			setSelectedCaptionId,
			setSelectedClipId,
			setSelectedZoomId,
		],
	);

	const handleClipSplit = useCallback(
		(splitMs: number) => {
			const target = clipRegions.find(
				(clip) => splitMs > clip.startMs && splitMs < clip.endMs,
			);
			if (
				target?.freezeFrames?.length &&
				!getRightClipFreezeFramesAfterSplit(target, Math.round(splitMs))
			) {
				toast.error(
					t(
						"editor.timeline.freezeSplitBlocked",
						"Remove the freeze frame before splitting after it.",
					),
				);
				return false;
			}
			const plan = planClipSplit({
				clipRegions,
				splitMs,
				createId: () => `clip-${nextClipIdRef.current++}`,
			});
			if (!plan) return false;
			// Zooms use timeline time, including when the clip plays at another speed.
			// Allocate IDs outside the state updater so Strict Mode cannot consume them twice.
			const splitAtMs = plan.left.endMs;
			const splitZooms = zoomRegions.flatMap((zoom) =>
				zoom.startMs < splitAtMs && splitAtMs < zoom.endMs
					? [
							{ ...zoom, endMs: splitAtMs },
							{ ...zoom, id: `zoom-${nextZoomIdRef.current++}`, startMs: splitAtMs },
						]
					: [zoom],
			);
			if (splitZooms.length !== zoomRegions.length) setZoomRegions(splitZooms);
			setClipRegions((current) =>
				current.flatMap((clip) =>
					clip.id === plan.targetId ? [plan.left, plan.right] : [clip],
				),
			);
			setSourceAudioTrackSettingsByClip((current) => {
				const inherited = current[plan.targetId];
				const next = { ...current };
				delete next[plan.targetId];
				// Undo can reuse IDs; a new half must never inherit stale overrides.
				delete next[plan.left.id];
				delete next[plan.right.id];
				if (inherited) {
					next[plan.left.id] = structuredClone(inherited);
					next[plan.right.id] = structuredClone(inherited);
				}
				return next;
			});
			handleSelectClip(plan.left.id);
			return true;
		},
		[
			t,
			clipRegions,
			nextClipIdRef,
			nextZoomIdRef,
			zoomRegions,
			setZoomRegions,
			handleSelectClip,
			setClipRegions,
			setSourceAudioTrackSettingsByClip,
		],
	);

	const handleClipSpanChange = useCallback(
		(id: string, span: ClipSequenceSpan) => {
			const oldClip = clipRegions.find((clip) => clip.id === id);
			const newStart = Math.round(span.start);
			const newEnd = Math.round(span.end);

			if (!oldClip) return false;
			if (span.sequenceIndex !== undefined) {
				applySequence(reorderClipSequence(clipRegions, id, span.sequenceIndex));
				return true;
			}
			const resized = changeClipSpan(oldClip, newStart, newEnd, sourceDurationMs);
			if (resized === oldClip) {
				toast.warning(
					t(
						"editor.timeline.freezeTrimBlocked",
						"Trim at a freeze frame boundary or outside it. Keep some moving footage.",
					),
					{ id: "freeze-trim-blocked" },
				);
				return false;
			}
			if (!hasSourceFootage(resized)) return false;
			applySequence(clipRegions.map((clip) => (clip === oldClip ? resized : clip)));
			return true;
		},
		[clipRegions, applySequence, sourceDurationMs, t],
	);

	const handleClipSpeedChange = useCallback(
		(speed: number) => {
			if (!selectedClipId || !Number.isFinite(speed) || speed <= 0) return;
			if (!supportsPreviewPlaybackRate(speed)) {
				toast.error(
					t(
						"editor.timeline.unsupportedSpeed",
						"This speed is not supported for preview on this device.",
					),
				);
				return;
			}

			applySequence(
				clipRegions.map((clip) =>
					clip.id === selectedClipId ? changeClipSpeed(clip, speed) : clip,
				),
			);
		},
		[clipRegions, selectedClipId, applySequence, t],
	);

	const handleClipMutedChange = useCallback(
		(muted: boolean) => {
			if (!selectedClipId) return;
			setClipRegions((current) =>
				current.map((clip) => (clip.id === selectedClipId ? { ...clip, muted } : clip)),
			);
		},
		[selectedClipId, setClipRegions],
	);
	const handleClipShowSourceAudioChange = useCallback(
		(showSourceAudio: boolean) => {
			if (!selectedClipId) return;
			setClipRegions((current) =>
				current.map((clip) =>
					clip.id === selectedClipId ? { ...clip, showSourceAudio } : clip,
				),
			);
		},
		[selectedClipId, setClipRegions],
	);

	const handleClipDelete = useCallback(
		(id: string) => {
			const index = clipRegions.findIndex((clip) => clip.id === id);
			if (index < 0) return;
			applySequence(clipRegions.filter((clip) => clip.id !== id));
			setSourceAudioTrackSettingsByClip((current) => {
				if (!(id in current)) return current;
				const next = { ...current };
				delete next[id];
				return next;
			});
			if (selectedClipId === id) {
				const neighbor = clipRegions[index + 1] ?? clipRegions[index - 1];
				handleSelectClip(neighbor?.id ?? null);
			}
		},
		[
			clipRegions,
			selectedClipId,
			applySequence,
			handleSelectClip,
			setSourceAudioTrackSettingsByClip,
		],
	);

	const canMergeClips = (ids: string[]) =>
		planClipMerge(clipRegions, ids, getSourceAudioTrackSettingsForClip) !== null;

	const handleClipMerge = (ids: string[]) => {
		const next = planClipMerge(clipRegions, ids, getSourceAudioTrackSettingsForClip);
		if (!next) return;
		const merged = next.find((clip) => ids.includes(clip.id));
		if (!merged) return;
		// The timeline duration and source mapping are unchanged: keep effects in place.
		setClipRegions(next);
		setSourceAudioTrackSettingsByClip((current) => {
			const updated = { ...current };
			for (const id of ids) if (id !== merged.id) delete updated[id];
			return updated;
		});
		handleSelectClip(merged.id);
	};

	const warnFreezeFrameBlocked = useCallback(
		(reason: ClipFreezeFrameBlockReason) => {
			toast.error(
				reason === "no-clip"
					? t(
							"editor.timeline.freezeNoClip",
							"Move the playhead over a clip to freeze a frame.",
						)
					: reason === "clip-overlap"
						? t(
								"editor.timeline.freezeClipOverlap",
								"The freeze frame would overlap the next clip. Move or split clips to make room first.",
							)
						: t(
								"editor.timeline.freezeZoomOverlap",
								"The freeze frame would push a zoom into another zoom. Move or delete the overlapping zoom first.",
							),
			);
		},
		[t],
	);

	const handleAddFreezeFrame = useCallback(
		(timelineMs: number) => {
			const existingFreezeFrameIds = clipRegions.flatMap((clip) =>
				(clip.freezeFrames ?? []).map(({ id }) => id),
			);
			const plan = planAddClipFreezeFrame({
				clipRegions,
				zoomRegions,
				timelineMs,
				durationMs: DEFAULT_FREEZE_FRAME_DURATION_MS,
				freezeFrameId: `freeze-${deriveNextId("freeze", existingFreezeFrameIds)}`,
			});
			if ("blockedReason" in plan) {
				warnFreezeFrameBlocked(plan.blockedReason);
				return;
			}
			if (plan.created) {
				applySequence(plan.clipRegions, plan.zoomRegions);
			}
			handleSelectClip(plan.clipId);
		},
		[clipRegions, handleSelectClip, applySequence, warnFreezeFrameBlocked, zoomRegions],
	);

	const handleFreezeFrameDurationChange = useCallback(
		(clipId: string, freezeFrameId: string, durationMs: number) => {
			const plan = planClipFreezeFrameDurationChange({
				clipRegions,
				zoomRegions,
				clipId,
				freezeFrameId,
				durationMs,
			});
			if (!plan) return;
			if ("blockedReason" in plan) {
				warnFreezeFrameBlocked(plan.blockedReason);
				return;
			}
			if (plan.clipRegions !== clipRegions) applySequence(plan.clipRegions, plan.zoomRegions);
		},
		[clipRegions, applySequence, warnFreezeFrameBlocked, zoomRegions],
	);

	const handleFreezeFrameDelete = useCallback(
		(clipId: string, freezeFrameId: string) => {
			const plan = planRemoveClipFreezeFrame({
				clipRegions,
				zoomRegions,
				clipId,
				freezeFrameId,
			});
			if (!plan) return;
			applySequence(plan.clipRegions, plan.zoomRegions);
		},
		[clipRegions, applySequence, zoomRegions],
	);
	return {
		canMergeClips,
		handleAddFreezeFrame,
		handleFreezeFrameDurationChange,
		handleFreezeFrameDelete,
		handleClipMerge,
		handleSelectClip,
		handleClipSplit,
		handleClipSpanChange,
		handleClipSpeedChange,
		handleClipMutedChange,
		handleClipShowSourceAudioChange,
		handleClipDelete,
	};
}
