import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback } from "react";
import { toast } from "@/components/ui/toast";
import type { SourceAudioTrackSettings } from "../audio/audioTypes";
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
	DEFAULT_IDLE_MIN_DURATION_MS,
	DEFAULT_IDLE_SPEED,
	detectIdleRanges,
	type IdleClipEditMode,
	planIdleClipEdit,
	subtractRanges,
} from "../idleClipEdit";
import type { ClipSequenceSpan } from "../timeline/core/timelineTypes";
import type {
	AnnotationRegion,
	AudioRegion,
	ClipRegion,
	CursorTelemetryPoint,
	EditorEffectSection,
	SpeedRegion,
	ZoomRegion,
} from "../types";
import {
	getPreviewPlaybackRateRange,
	supportsPreviewPlaybackRate,
} from "../videoPlayback/playbackRate";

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
	/** Source-time cursor samples for the current recording; empty while loading. */
	cursorTelemetry: CursorTelemetryPoint[];
	/** Legacy source-time speed regions; idle detection never overlaps them. */
	speedRegions: SpeedRegion[];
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
	cursorTelemetry,
	speedRegions,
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
		(edited: ClipRegion[]) => {
			const next = packClipSequence(edited);
			setClipRegions(next);
			setZoomRegions((current) => rippleRegions(current, clipRegions, next));
			setAnnotationRegions((current) => rippleRegions(current, clipRegions, next));
			setAudioRegions((current) => rippleRegionAnchors(current, clipRegions, next));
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

	const handleIdleClipEdit = useCallback(
		(mode: IdleClipEditMode) => {
			if (cursorTelemetry.length < 2) {
				toast.info(
					t("timeline.idle.noTelemetry", "No cursor activity data for this recording"),
				);
				return;
			}
			let speed = DEFAULT_IDLE_SPEED;
			if (mode === "speed" && !supportsPreviewPlaybackRate(speed)) {
				speed = getPreviewPlaybackRateRange().max;
				if (speed <= 1) {
					toast.error(
						t(
							"editor.timeline.unsupportedSpeed",
							"This speed is not supported for preview on this device.",
						),
					);
					return;
				}
			}
			const idleRanges = subtractRanges(
				detectIdleRanges(cursorTelemetry, { durationMs: sourceDurationMs }),
				speedRegions,
			);
			const plan = planIdleClipEdit({
				clipRegions,
				idleRanges,
				mode,
				speed,
				excludedRanges: speedRegions,
				createId: () => `clip-${nextClipIdRef.current++}`,
			});
			if (!plan) {
				toast.info(
					t(
						"timeline.idle.noneFound",
						"No idle parts longer than {{seconds}} s found in normal-speed clips",
						{
							seconds: DEFAULT_IDLE_MIN_DURATION_MS / 1000,
						},
					),
				);
				return;
			}

			if (plan.clipRegions.length === 0) {
				toast.info(
					t(
						"timeline.idle.allIdle",
						"Cutting would remove all footage. Try speeding it up instead.",
					),
				);
				return;
			}

			// Ripple through the split sequence: it maps exactly like the original
			// clips, but its piece IDs match the edited clips.
			const { splitClips, clipRegions: next, parentIds } = plan;
			setClipRegions(next);
			setZoomRegions((current) => rippleRegions(current, splitClips, next));
			setAnnotationRegions((current) => rippleRegions(current, splitClips, next));
			const oldEnd = splitClips[splitClips.length - 1].endMs;
			const newEnd = next[next.length - 1].endMs;
			setAudioRegions((current) =>
				audioAfterCut(
					current,
					rippleRegionAnchors(current, splitClips, next),
					oldEnd,
					newEnd,
				),
			);
			setSourceAudioTrackSettingsByClip((current) => {
				const updated = { ...current };
				const nextIds = new Set(next.map((clip) => clip.id));
				for (const [id, parentId] of Object.entries(parentIds)) {
					if (id === parentId) continue;
					// Undo can reuse IDs; a new piece must never inherit stale overrides,
					// and a cut piece must not leave one behind for a later clip.
					delete updated[id];
					if (current[parentId] && nextIds.has(id)) {
						updated[id] = structuredClone(current[parentId]);
					}
				}
				for (const parentId of new Set(Object.values(parentIds))) {
					if (!next.some((clip) => clip.id === parentId)) delete updated[parentId];
				}
				return updated;
			});
			if (selectedClipId && !next.some((clip) => clip.id === selectedClipId)) {
				handleSelectClip(null);
			}
			toast.success(
				mode === "cut"
					? t("timeline.idle.cutCount", "Cut {{count}} idle part(s)", {
							count: plan.idleCount,
						})
					: t(
							"timeline.idle.spedUpCount",
							"Sped up {{count}} idle part(s) to {{speed}}×",
							{
								count: plan.idleCount,
								speed,
							},
						),
			);
		},
		[
			clipRegions,
			cursorTelemetry,
			speedRegions,
			sourceDurationMs,
			selectedClipId,
			nextClipIdRef,
			handleSelectClip,
			setClipRegions,
			setZoomRegions,
			setAnnotationRegions,
			setAudioRegions,
			setSourceAudioTrackSettingsByClip,
			t,
		],
	);

	return {
		canMergeClips,
		handleIdleClipEdit,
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
