import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { TimelineEditorHandle } from "../timeline/TimelineEditor";
import type { ClipRegion, ZoomRegion } from "../types";
import type { VideoPlaybackRef } from "../VideoPlayback";
import { resolveAdjacentFrameTarget } from "../videoPlayback/frameStepping";

interface UseEditorPlaybackControlsParams {
	videoPlaybackRef: RefObject<VideoPlaybackRef | null>;
	timelineRef: RefObject<TimelineEditorHandle | null>;
	playSourceAudioPreview: () => void;
	onPreviewSeek: () => void;
	clipRegions: readonly ClipRegion[];
	zoomRegions: readonly ZoomRegion[];
	timelinePlayheadTime: number;
	timelineDuration: number;
	sourceFrameTimestamps?: ArrayLike<number> | null;
	sourceFrameRate?: number | null;
}

export function useEditorPlaybackControls({
	videoPlaybackRef,
	timelineRef,
	playSourceAudioPreview,
	onPreviewSeek,
	clipRegions,
	zoomRegions,
	timelinePlayheadTime,
	timelineDuration,
	sourceFrameTimestamps,
	sourceFrameRate,
}: UseEditorPlaybackControlsParams) {
	const lastSeekTargetRef = useRef(timelinePlayheadTime);

	useEffect(() => {
		lastSeekTargetRef.current = timelinePlayheadTime;
	}, [timelinePlayheadTime]);

	const getActivePlayback = useCallback(() => videoPlaybackRef.current, [videoPlaybackRef]);

	const startPlayback = useCallback(() => {
		const playback = getActivePlayback();
		if (!playback?.video) return;

		if (playback.isPlayPending) {
			playback.pause();
			return;
		}

		playSourceAudioPreview();
		playback.play().catch((error) => console.error("Video play failed:", error));
	}, [getActivePlayback, playSourceAudioPreview]);

	const togglePlayPause = useCallback(() => {
		const playback = getActivePlayback();
		const video = playback?.video;
		if (!playback || !video) return;

		if (playback.isPlaying) playback.pause();
		else startPlayback();
	}, [getActivePlayback, startPlayback]);

	const handleSeek = useCallback(
		(time: number, options: { pause?: boolean; endpointFrameSeconds?: number } = {}) => {
			const playback = getActivePlayback();
			const video = playback?.video;
			if (!video) return;

			if (options.pause) playback.pause();
			const accepted =
				options.endpointFrameSeconds === undefined
					? playback.seekTimeline(time)
					: playback.seekTimeline(time, options.endpointFrameSeconds);
			if (!accepted) return;
			lastSeekTargetRef.current = time;
			onPreviewSeek();
		},
		[getActivePlayback, onPreviewSeek],
	);

	const handleTimelineHover = useCallback(
		(time: number | null) => getActivePlayback()?.previewTimeline(time),
		[getActivePlayback],
	);

	const handleTimelineSeek = useCallback(
		(time: number) => handleSeek(time, { pause: true }),
		[handleSeek],
	);

	const handlePreviewSkip = useCallback(
		(direction: "backward" | "forward") => {
			const forward = direction === "forward";
			const currentMs = lastSeekTargetRef.current * 1000;
			const durationMs = timelineDuration * 1000;
			const points = [
				...clipRegions.map((clip) => clip.startMs),
				...zoomRegions.map((zoom) => zoom.startMs),
				...(timelineRef.current?.keyframes ?? []).map((keyframe) => keyframe.time),
			];
			let targetMs = forward ? durationMs : 0;
			for (const point of points) {
				const nearer = forward
					? point > currentMs + 1 && point < targetMs
					: point < currentMs - 1 && point > targetMs;
				if (nearer) targetMs = point;
			}
			handleSeek(targetMs / 1000);
		},
		[clipRegions, handleSeek, timelineDuration, timelineRef, zoomRegions],
	);

	const stepFrame = useCallback(
		(direction: "backward" | "forward", fpsOverride?: number) => {
			const hasExplicitFps =
				typeof fpsOverride === "number" && Number.isFinite(fpsOverride) && fpsOverride > 0;
			const target = resolveAdjacentFrameTarget({
				endpointFrameSeconds: getActivePlayback()?.endpointFrameSeconds,
				currentTimeSeconds: lastSeekTargetRef.current,
				direction,
				timelineDurationSeconds: timelineDuration,
				clipRegions,
				sourceFrameTimestampsSeconds: hasExplicitFps ? null : sourceFrameTimestamps,
				fallbackFps: hasExplicitFps ? fpsOverride : sourceFrameRate,
			});
			handleSeek(target.time, {
				pause: true,
				endpointFrameSeconds: target.endpointFrameSeconds,
			});
		},
		[
			clipRegions,
			getActivePlayback,
			handleSeek,
			sourceFrameRate,
			sourceFrameTimestamps,
			timelineDuration,
		],
	);

	const stepFrameForward = useCallback((fps?: number) => stepFrame("forward", fps), [stepFrame]);

	const stepFrameBackward = useCallback(
		(fps?: number) => stepFrame("backward", fps),
		[stepFrame],
	);

	const stepTimeSeconds = useCallback(
		(seconds: number) => {
			const baseTime = lastSeekTargetRef.current;
			const targetTime = Math.max(0, Math.min(timelineDuration, baseTime + seconds));
			handleSeek(targetTime, { pause: true });
		},
		[handleSeek, timelineDuration],
	);

	return {
		startPlayback,
		togglePlayPause,
		handleSeek,
		handleTimelineSeek,
		handleTimelineHover,
		handlePreviewSkip,
		stepFrameBackward,
		stepFrameForward,
		stepTimeSeconds,
	};
}
