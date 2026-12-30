import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback } from "react";
import { toast } from "@/components/ui/toast";
import type { SourceAudioTrackSettings } from "../audio/audioTypes";
import { captionsAfterCuts } from "../captionCuts";
import { planClipMerge } from "../clipMerge";
import {
	audioAfterCut,
	packClipSequence,
	reorderClipSequence,
	rippleRegionAnchors,
	rippleRegions,
} from "../clipSequence";
import { changeClipSpan, changeClipSpeed, hasSourceFootage } from "../clipSpanChange";
import { planClipSplit } from "../clipSplit";
import {
	planSourceRangeRemoval,
	type SourceRemovalRange,
	summarizeRemovalRanges,
} from "../fillerSilenceRemoval";
import type { ClipSequenceSpan } from "../timeline/core/timelineTypes";
import type {
	AnnotationRegion,
	AudioRegion,
	CaptionCue,
	ClipRegion,
	EditorEffectSection,
	ZoomRegion,
} from "../types";
import { supportsPreviewPlaybackRate } from "../videoPlayback/playbackRate";

type Translator = (
	key: string,
	fallback?: string,
	params?: Record<string, string | number>,
) => string;

interface UseClipRegionCommandsParams {
	autoCaptions: CaptionCue[];
	setAutoCaptions: Dispatch<SetStateAction<CaptionCue[]>>;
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
	autoCaptions,
	setAutoCaptions,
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
		(edited: ClipRegion[], before: ClipRegion[] = clipRegions) => {
			const next = packClipSequence(edited);
			setClipRegions(next);
			setZoomRegions((current) => rippleRegions(current, before, next));
			setAnnotationRegions((current) => rippleRegions(current, before, next));
			// A trailing cut shortens the pieces, but only anchors beyond the original
			// footage should keep their distance from the end.
			const originalEndMs = Math.max(0, ...clipRegions.map((clip) => clip.endMs));
			setAudioRegions((current) => {
				const rippled = rippleRegionAnchors(current, before, next, originalEndMs);
				if (before === clipRegions) return rippled;
				return audioAfterCut(
					current,
					rippled,
					originalEndMs,
					next[next.length - 1]?.endMs ?? 0,
				);
			});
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
			if (!hasSourceFootage(resized)) return false;
			applySequence(clipRegions.map((clip) => (clip === oldClip ? resized : clip)));
			return true;
		},
		[clipRegions, applySequence, sourceDurationMs],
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

	const handleRemoveSourceRanges = useCallback(
		(ranges: SourceRemovalRange[]) => {
			const plan = planSourceRangeRemoval({
				clipRegions,
				ranges,
				createId: () => `clip-${nextClipIdRef.current++}`,
			});
			if (!plan) return;
			// The pieces keep their pre-pack positions so effects ripple from the cut.
			applySequence(plan.pieces, plan.pieces);
			setAutoCaptions(captionsAfterCuts(autoCaptions, plan.cuts));
			const keptIds = new Set(plan.pieces.map((piece) => piece.id));
			setSourceAudioTrackSettingsByClip((current) => {
				const next = { ...current };
				for (const [id, source] of Object.entries(plan.inheritedFrom)) {
					delete next[id];
					if (current[source]) next[id] = structuredClone(current[source]);
				}
				for (const clip of clipRegions) if (!keptIds.has(clip.id)) delete next[clip.id];
				return next;
			});
			if (selectedClipId && !keptIds.has(selectedClipId)) handleSelectClip(null);
			const { fillerCount, silenceCount, removedMs } = summarizeRemovalRanges(
				ranges,
				clipRegions,
			);
			toast.success(
				t(
					"editor.timeline.fillersSilencesRemoved",
					"Removed filler words: {{fillers}}, pauses: {{silences}} ({{seconds}}s)",
					{
						fillers: fillerCount,
						silences: silenceCount,
						seconds: new Intl.NumberFormat(document.documentElement.lang || undefined, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						}).format(removedMs / 1000),
					},
				),
			);
		},
		[
			autoCaptions,
			setAutoCaptions,
			clipRegions,
			nextClipIdRef,
			applySequence,
			selectedClipId,
			handleSelectClip,
			setSourceAudioTrackSettingsByClip,
			t,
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

	return {
		canMergeClips,
		handleClipMerge,
		handleSelectClip,
		handleClipSplit,
		handleClipSpanChange,
		handleClipSpeedChange,
		handleClipMutedChange,
		handleClipShowSourceAudioChange,
		handleClipDelete,
		handleRemoveSourceRanges,
	};
}
