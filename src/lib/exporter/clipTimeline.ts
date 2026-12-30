import { type ClipRegion, getClipSourceStartMs } from "@/components/video-editor/types";

/** Trim-only native paths concatenate source ranges; they cannot place clips. */
export function requiresClipTimelineRendering(clips?: ClipRegion[]): boolean {
	if (!clips) return false;
	return (
		clips.length !== 1 ||
		clips[0].startMs !== 0 ||
		getClipSourceStartMs(clips[0]) !== 0 ||
		Boolean(clips[0].freezeFrames?.length) ||
		clips[0].speed !== 1
	);
}
