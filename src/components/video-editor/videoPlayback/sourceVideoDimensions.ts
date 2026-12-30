import type { VideoPlaybackRef } from "./playbackTypes";

/** Project geometry and exports use source pixels, not the preview texture's dimensions. */
export function getSourceVideoDimensions(
	playback: Pick<VideoPlaybackRef, "video" | "originalVideoDimensions"> | null,
) {
	if (playback?.originalVideoDimensions) return playback.originalVideoDimensions;
	const video = playback?.video;
	if (!video?.videoWidth || !video.videoHeight) return null;
	return { width: video.videoWidth, height: video.videoHeight };
}
