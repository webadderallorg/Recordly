import {
	type Dispatch,
	type MutableRefObject,
	type SetStateAction,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { toast } from "@/components/ui/toast";
import { resolveAutoCaptionSourcePath } from "../autoCaptionSource";
import { rippleRegionAnchors, rippleRegions } from "../clipSequence";
import {
	applySourceCuts,
	audioSettingsAfterCuts,
	captionsAfterCuts,
	FILLER_WORDS,
	planDeadAirCuts,
	planFillerCuts,
	type SourceRange,
} from "../speechTidy";
import type {
	AnnotationRegion,
	AudioRegion,
	CaptionCue,
	ClipRegion,
	SourceAudioTrackSettings,
	ZoomRegion,
} from "../types";
import { getClipSourceEndMs, getClipSourceStartMs } from "../types";

type Translator = (
	key: string,
	fallback?: string,
	params?: Record<string, string | number>,
) => string;

export type TidyKind = "dead-air" | "filler";

export interface TidyPreview {
	kind: TidyKind;
	choices?: { term: string; ranges: SourceRange[]; selected: boolean }[];
	ranges: SourceRange[];
	removedMs: number;
}

interface UseSpeechTidyCommandsParams {
	t: Translator;
	videoPath: string | null;
	videoSourcePath: string | null;
	currentSourcePath: string | null;
	clipRegions: ClipRegion[];
	setSourceAudioTrackSettingsByClip: Dispatch<
		SetStateAction<Record<string, SourceAudioTrackSettings>>
	>;
	setClipRegions: Dispatch<SetStateAction<ClipRegion[]>>;
	setZoomRegions: Dispatch<SetStateAction<ZoomRegion[]>>;
	setAnnotationRegions: Dispatch<SetStateAction<AnnotationRegion[]>>;
	setAudioRegions: Dispatch<SetStateAction<AudioRegion[]>>;
	autoCaptions: CaptionCue[];
	setAutoCaptions: Dispatch<SetStateAction<CaptionCue[]>>;
	setSelectedClipId: Dispatch<SetStateAction<string | null>>;
	nextClipIdRef: MutableRefObject<number>;
}

export function useSpeechTidyCommands({
	t,
	videoPath,
	videoSourcePath,
	currentSourcePath,
	clipRegions,
	setSourceAudioTrackSettingsByClip,
	setClipRegions,
	setZoomRegions,
	setAnnotationRegions,
	setAudioRegions,
	autoCaptions,
	setAutoCaptions,
	setSelectedClipId,
	nextClipIdRef,
}: UseSpeechTidyCommandsParams) {
	const [isDetectingDeadAir, setIsDetectingDeadAir] = useState(false);
	const [tidyPreview, setTidyPreview] = useState<TidyPreview | null>(null);

	const revision = useRef(0);
	const handleCancelTidyPreview = useCallback(() => {
		revision.current++;
		setTidyPreview(null);
		setIsDetectingDeadAir(false);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Any change to the source, cuts or transcript invalidates the pending preview.
	useLayoutEffect(() => {
		handleCancelTidyPreview();
		return () => {
			revision.current++;
		};
	}, [
		autoCaptions,
		clipRegions,
		currentSourcePath,
		videoPath,
		videoSourcePath,
		handleCancelTidyPreview,
	]);

	const handleRemoveDeadAir = useCallback(async () => {
		handleCancelTidyPreview();
		const request = revision.current;
		const sourcePath = resolveAutoCaptionSourcePath({
			videoSourcePath,
			videoPath,
			currentVideoPath: currentSourcePath,
		});
		if (!sourcePath) {
			toast.error(t("editor.tidy.noSource", "No source video is loaded"));
			return;
		}
		setIsDetectingDeadAir(true);
		try {
			const result = await window.electronAPI.detectRecordingSilence({
				videoPath: sourcePath,
			});
			if (request !== revision.current) return;
			if (!result.success || !result.intervals) {
				toast.error(
					t("editor.tidy.analyzeFailed", "Could not analyze the recording audio."),
				);
				return;
			}
			const sourceEndMs = clipRegions.reduce(
				(end, clip) => Math.max(end, getClipSourceEndMs(clip)),
				0,
			);
			const ranges = planDeadAirCuts(result.intervals, sourceEndMs);
			if (!ranges.length) {
				toast.info(t("editor.tidy.noDeadAir", "No long pauses found."));
				return;
			}
			const { removedMs } = applySourceCuts(clipRegions, ranges, () => "");
			if (removedMs <= 0) {
				toast.info(t("editor.tidy.nothingToRemove", "Nothing to remove on the timeline."));
				return;
			}
			setTidyPreview({ kind: "dead-air", ranges, removedMs });
		} catch {
			if (request === revision.current)
				toast.error(
					t("editor.tidy.analyzeFailed", "Could not analyze the recording audio."),
				);
		} finally {
			if (request === revision.current) setIsDetectingDeadAir(false);
		}
	}, [clipRegions, currentSourcePath, handleCancelTidyPreview, t, videoPath, videoSourcePath]);

	const handleRemoveFillerWords = useCallback(() => {
		handleCancelTidyPreview();
		// "original" doesn't identify the spoken language. Terms such as German
		// "er" and Portuguese "um" need explicit opt-in before cutting footage.
		const choices = FILLER_WORDS.map((term) => ({
			term,
			selected: false,
			ranges: planFillerCuts(autoCaptions, [term]).filter((word) =>
				clipRegions.some(
					(clip) =>
						word.startMs < getClipSourceEndMs(clip) &&
						word.endMs > getClipSourceStartMs(clip),
				),
			),
		})).filter((choice) => choice.ranges.length);
		if (!choices.length) {
			toast.info(t("editor.tidy.noFiller", "No filler words found."));
			return;
		}
		setTidyPreview({ kind: "filler", choices, ranges: [], removedMs: 0 });
	}, [autoCaptions, clipRegions, handleCancelTidyPreview, t]);

	const handleFillerChange = useCallback(
		(term: string, selected: boolean) => {
			setTidyPreview((current) => {
				if (!current?.choices) return current;
				const choices = current.choices.map((choice) =>
					choice.term === term ? { ...choice, selected } : choice,
				);
				const ranges = choices.flatMap((choice) => (choice.selected ? choice.ranges : []));
				const { removedMs } = applySourceCuts(clipRegions, ranges, () => "");
				return { ...current, choices, ranges, removedMs };
			});
		},
		[clipRegions],
	);

	const handleApplyTidyPreview = useCallback(() => {
		if (!tidyPreview || tidyPreview.removedMs <= 0) return;
		const result = applySourceCuts(
			clipRegions,
			tidyPreview.ranges,
			() => `clip-${nextClipIdRef.current++}`,
		);
		setSourceAudioTrackSettingsByClip((current) => audioSettingsAfterCuts(current, result));
		setClipRegions(result.clips);
		setAutoCaptions(captionsAfterCuts(autoCaptions, result.cuts));
		setZoomRegions((current) => rippleRegions(current, result.before, result.clips));
		setAnnotationRegions((current) => rippleRegions(current, result.before, result.clips));
		setAudioRegions((current) =>
			rippleRegionAnchors(current, result.before, result.clips, result.originalEndMs),
		);
		setSelectedClipId((current) =>
			current && result.clips.some((clip) => clip.id === current) ? current : null,
		);
		setTidyPreview(null);
	}, [
		clipRegions,
		nextClipIdRef,
		autoCaptions,
		setAutoCaptions,
		setAnnotationRegions,
		setAudioRegions,
		setSourceAudioTrackSettingsByClip,
		setClipRegions,
		setSelectedClipId,
		setZoomRegions,
		tidyPreview,
	]);

	return {
		isDetectingDeadAir,
		tidyPreview,
		handleRemoveDeadAir,
		handleRemoveFillerWords,
		handleFillerChange,
		handleApplyTidyPreview,
		handleCancelTidyPreview,
	};
}
