import { remapZoomRegionsForClipChange } from "./clipFreezeFrames";
import { changeClipSpeed } from "./clipSpanChange";
import type { ClipRegion, ZoomRegion } from "./types";

export type ClipSpeedChangeBlockReason = "clip-overlap" | "zoom-overlap";

export interface ClipSpeedChangePlan {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
}

export interface BlockedClipSpeedChange {
	blockedReason: ClipSpeedChangeBlockReason;
}

export function formatClipSpeedLabel(speed: number): string | null {
	if (!Number.isFinite(speed) || speed <= 0 || speed === 1) {
		return null;
	}

	return `${Number.isInteger(speed) ? speed.toFixed(0) : speed.toString()}x`;
}

export function planClipSpeedChange(params: {
	clipRegions: ClipRegion[];
	zoomRegions: ZoomRegion[];
	selectedClipId: string;
	speed: number;
}): ClipSpeedChangePlan | BlockedClipSpeedChange | null {
	const { clipRegions, zoomRegions, selectedClipId, speed } = params;
	if (!selectedClipId || !Number.isFinite(speed) || speed <= 0) {
		return null;
	}

	const clip = clipRegions.find((candidate) => candidate.id === selectedClipId);
	if (!clip) {
		return null;
	}

	const updatedClip = changeClipSpeed(clip, speed);
	const nextClip = clipRegions
		.filter((candidate) => candidate.id !== selectedClipId && candidate.startMs >= clip.endMs)
		.sort((left, right) => left.startMs - right.startMs)[0];

	if (nextClip && updatedClip.endMs > nextClip.startMs) {
		return { blockedReason: "clip-overlap" };
	}

	const zoomPlan = remapZoomRegionsForClipChange(zoomRegions, clip, updatedClip);
	if (zoomPlan.hasOverlap) {
		return { blockedReason: "zoom-overlap" };
	}
	return {
		clipRegions: clipRegions.map((candidate) =>
			candidate.id === selectedClipId ? updatedClip : candidate,
		),
		zoomRegions: zoomPlan.zoomRegions,
	};
}
