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
	fillerTerms,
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
	removesAll: boolean;
}

function previewCuts(clips: ClipRegion[], ranges: SourceRange[]) {
	const result = applySourceCuts(clips, ranges, () => "");
	return { ranges, removedMs: result.removedMs, removesAll: result.clips.length === 0 };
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
	const [analyzing, setAnalyzing] = useState<TidyKind | null>(null);
	const [tidyPreview, setTidyPreview] = useState<TidyPreview | null>(null);

	const activeScan = useRef<symbol | null>(null);
	const cancelScan = useCallback(() => {
		if (!activeScan.current) return;
		activeScan.current = null;
		void window.electronAPI
			.cancelRecordingSilence()
			.catch((error) => console.warn("Could not stop audio scan", error));
	}, []);
	const handleCancelTidyPreview = useCallback(() => {
		cancelScan();
		setTidyPreview(null);
		setAnalyzing(null);
	}, [cancelScan]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Any change to the source, cuts or transcript invalidates the pending preview.
	useLayoutEffect(() => {
		handleCancelTidyPreview();
		return cancelScan;
	}, [
		autoCaptions,
		clipRegions,
		currentSourcePath,
		cancelScan,
		videoPath,
		videoSourcePath,
		handleCancelTidyPreview,
	]);

	const analyze = useCallback(
		async (kind: TidyKind) => {
			handleCancelTidyPreview();

			const sourcePath = resolveAutoCaptionSourcePath({
				videoSourcePath,
				videoPath,
				currentVideoPath: currentSourcePath,
			});
			if (!sourcePath) {
				toast.error(t("editor.tidy.noSource", "No source video is loaded"));
				return;
			}
			const request = Symbol();
			activeScan.current = request;
			setAnalyzing(kind);
			try {
				const result = await window.electronAPI.detectRecordingSilence({
					videoPath: sourcePath,
					...(kind === "filler" && { protectOtherTracks: true }),
				});
				if (request !== activeScan.current) return;
				if (!result.success || !result.intervals) {
					toast.error(
						t("editor.tidy.analyzeFailed", "Could not analyze the recording audio."),
					);
					return;
				}
				if (kind === "filler") {
					// "original" doesn't identify the spoken language. Terms such as German
					// "er" and Portuguese "um" need explicit opt-in before cutting footage.
					const choices = fillerTerms(autoCaptions)
						.map((term) => ({
							term,
							selected: false,
							ranges: planFillerCuts(autoCaptions, [term]).filter(
								(word) =>
									result.intervals?.some(
										(span) =>
											span.startMs <= word.startMs &&
											span.endMs >= word.endMs,
									) &&
									clipRegions.some(
										(clip) =>
											word.startMs < getClipSourceEndMs(clip) &&
											word.endMs > getClipSourceStartMs(clip),
									),
							),
						}))
						.filter((choice) => choice.ranges.length);
					if (!choices.length) {
						toast.info(t("editor.tidy.noFiller", "No filler words found."));
						return;
					}
					setTidyPreview({
						kind: "filler",
						choices,
						ranges: [],
						removedMs: 0,
						removesAll: false,
					});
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
				const preview = previewCuts(clipRegions, ranges);
				if (preview.removedMs <= 0) {
					toast.info(
						t("editor.tidy.nothingToRemove", "Nothing to remove on the timeline."),
					);
					return;
				}
				setTidyPreview({ kind: "dead-air", ...preview });
			} catch {
				if (request === activeScan.current)
					toast.error(
						t("editor.tidy.analyzeFailed", "Could not analyze the recording audio."),
					);
			} finally {
				if (request === activeScan.current) {
					activeScan.current = null;
					setAnalyzing(null);
				}
			}
		},
		[
			autoCaptions,
			clipRegions,
			currentSourcePath,
			handleCancelTidyPreview,
			t,
			videoPath,
			videoSourcePath,
		],
	);

	const handleFillerChange = useCallback(
		(term: string, selected: boolean) => {
			setTidyPreview((current) => {
				if (!current?.choices) return current;
				const choices = current.choices.map((choice) =>
					choice.term === term ? { ...choice, selected } : choice,
				);
				const ranges = choices.flatMap((choice) => (choice.selected ? choice.ranges : []));
				return { ...current, choices, ...previewCuts(clipRegions, ranges) };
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
		if (!result.clips.length) return;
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
		analyzing,
		tidyPreview,
		handleRemoveDeadAir: () => analyze("dead-air"),
		handleRemoveFillerWords: () => analyze("filler"),
		handleFillerChange,
		handleApplyTidyPreview,
		handleCancelTidyPreview,
	};
}
