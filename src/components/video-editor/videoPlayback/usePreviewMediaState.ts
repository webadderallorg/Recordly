import { useCallback, useEffect, useRef, useState } from "react";
import { mapTimelineTimeToSourceTime } from "../types";
import {
	type createClipPlayback,
	type EndpointFrame,
	endpointFrameAt,
	findPreviewClipAtTimelineTime,
} from "./clipPlayback";
import type { PlaybackProps } from "./playbackProps";
import type { createPreviewRenderLoop } from "./previewRenderLoop";
import { PreviewVideoSource } from "./previewVideoSource";
import { usePreviewVideoReady } from "./usePreviewVideoReady";
export function usePreviewMediaState(
	input: Pick<
		PlaybackProps,
		"videoPath" | "timelineTime" | "clipRegions" | "onError" | "isPlaying" | "suspendRendering"
	>,
) {
	const { videoPath, clipRegions, onError, isPlaying, suspendRendering } = input;
	const [hoverTime, setHoverTime] = useState<number | null>(null);
	const timelineTime = hoverTime ?? input.timelineTime;

	const videoRef = useRef<HTMLVideoElement | null>(null);

	const previewVideoSourceRef = useRef(new PreviewVideoSource());
	const previewRenderLoopRef = useRef<ReturnType<typeof createPreviewRenderLoop> | null>(null);

	const attachVideo = useCallback((video: HTMLVideoElement | null) => {
		if (video !== videoRef.current) {
			// Ref detachment precedes passive cleanup. Stop sampling before the source is destroyed.
			previewRenderLoopRef.current?.dispose();
		}
		// VideoSource.destroy() clears the media URL, so only destroy it when
		// React detaches the element, never during a layout effect cleanup.
		previewVideoSourceRef.current.setVideo(video);
		videoRef.current = video;
	}, []);

	const videoReady = usePreviewVideoReady(videoRef, videoPath);

	const [endpointFrame, setEndpointFrame] = useState<EndpointFrame | undefined>(undefined);
	const selectedSource =
		hoverTime === null
			? endpointFrameAt(endpointFrame, timelineTime * 1000, clipRegions)
			: undefined;
	const currentTime =
		selectedSource ?? mapTimelineTimeToSourceTime(timelineTime * 1000, clipRegions) / 1000;

	const isGap = !findPreviewClipAtTimelineTime(timelineTime * 1000, clipRegions);

	const clipRegionsRef = useRef(clipRegions);

	const clipPlaybackRef = useRef<ReturnType<typeof createClipPlayback> | null>(null);

	const onPlaybackErrorRef = useRef(onError);

	const timelineTimeRef = useRef(timelineTime);

	useEffect(() => {
		onPlaybackErrorRef.current = onError;
		timelineTimeRef.current = timelineTime;
	}, [onError, timelineTime]);

	const currentTimeRef = useRef(0);

	useEffect(() => {
		// Once attached, the transport writes the exact decoder clock in onTime.
		// A passive render may already be behind a newer seek to the same endpoint.
		if (!clipPlaybackRef.current || isGap) currentTimeRef.current = currentTime * 1000;
	}, [currentTime, isGap]);

	useEffect(() => {
		clipRegionsRef.current = clipRegions;
		clipPlaybackRef.current?.refresh();
	}, [clipRegions]);

	const isPlayingRef = useRef(isPlaying);

	const suspendRenderingRef = useRef(suspendRendering);

	const isSeekingRef = useRef(false);

	const shouldSnapPausedFrameRef = useRef(false);
	const shouldRegenerateFrameRef = useRef(false);

	const lastBackgroundSyncTimeRef = useRef<number | null>(null);

	const bgVideoRef = useRef<HTMLVideoElement | null>(null);

	const lastRenderedContentTimeRef = useRef<number | null>(null);

	const requestPreviewRender = useCallback(() => {
		previewRenderLoopRef.current?.requestRender();
	}, []);

	/** Requests one exact composition after an output-affecting edit while paused. */
	const requestPausedFrameRefresh = useCallback(() => {
		if (!isPlayingRef.current) {
			shouldSnapPausedFrameRef.current = true;
			requestPreviewRender();
		}
	}, [requestPreviewRender]);

	const regenerateFrame = useCallback(() => {
		shouldRegenerateFrameRef.current = true;
		requestPreviewRender();
	}, [requestPreviewRender]);
	return {
		timelineTime,
		setHoverTime,
		setEndpointFrame,
		videoRef,
		previewVideoSourceRef,
		attachVideo,
		videoReady,
		currentTime,
		isGap,
		clipRegionsRef,
		clipPlaybackRef,
		onPlaybackErrorRef,
		timelineTimeRef,
		currentTimeRef,
		isPlayingRef,
		suspendRenderingRef,
		isSeekingRef,
		shouldSnapPausedFrameRef,
		shouldRegenerateFrameRef,
		regenerateFrame,
		lastBackgroundSyncTimeRef,
		bgVideoRef,
		lastRenderedContentTimeRef,
		requestPausedFrameRefresh,
		requestPreviewRender,
		previewRenderLoopRef,
	};
}
