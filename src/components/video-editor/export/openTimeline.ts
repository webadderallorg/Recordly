import { toFileUrl } from "../projectMediaPaths";
import {
	type ClipRegion,
	getClipSourceStartMs,
	sortClipRegions,
	type TrimRegion,
	trimsToClips,
} from "../types";

export type TimelineEdits = {
	clips: ClipRegion[];
	trims: TrimRegion[];
	hasSpeedChanges: boolean;
};

type Input = TimelineEdits & {
	name: string;
	sourcePath: string;
	duration: number;
	frameRate: number;
};

// Probes may report 29.97 for 30000/1001. Rounding the rate accumulates
// several frames of drift over a long take.
function timelineRate(fps: number) {
	for (const nominal of [24, 30, 60, 120]) {
		const rate = (nominal * 1000) / 1001;
		if (Math.abs(fps - rate) < 0.001) return rate;
	}
	return fps;
}

/** A cuts-only video track. No rendered frames or project metadata are embedded. */
export function buildOpenTimeline({
	name,
	sourcePath,
	duration,
	frameRate,
	clips,
	trims,
	hasSpeedChanges,
}: Input) {
	if (hasSpeedChanges) throw new Error("Speed changes are unsupported");
	if (
		!Number.isFinite(frameRate) ||
		frameRate <= 0 ||
		!Number.isFinite(duration) ||
		duration <= 0
	) {
		throw new Error("Invalid source timing");
	}
	const rate = timelineRate(frameRate);
	const frame = (ms: number) => Math.round((ms * rate) / 1000);
	const time = (value: number) => ({ OTIO_SCHEMA: "RationalTime.1", value, rate });
	const range = (start: number, length: number) => ({
		OTIO_SCHEMA: "TimeRange.1",
		start_time: time(start),
		duration: time(length),
	});
	const total = Math.round(duration * rate);
	const media = {
		OTIO_SCHEMA: "ExternalReference.1",
		target_url: toFileUrl(sourcePath),
		available_range: range(0, total),
	};
	const children = [];
	let cursor = 0;
	const ordered = clips.length ? sortClipRegions(clips) : trimsToClips(trims, duration * 1000);
	for (const clip of ordered) {
		const start = frame(clip.startMs);
		const end = frame(clip.endMs);
		const source = frame(getClipSourceStartMs(clip));
		const length = end - start;
		if (
			clip.speed !== 1 ||
			![start, end, source].every(Number.isSafeInteger) ||
			start < cursor ||
			length < 1 ||
			source < 0 ||
			source + length > total
		) {
			throw new Error("Cannot represent this cut at the source frame rate");
		}
		// Legacy trims remove time. Explicit clip placement can leave gaps.
		if (clips.length && start > cursor) {
			children.push({ OTIO_SCHEMA: "Gap.1", source_range: range(0, start - cursor) });
		}
		children.push({
			OTIO_SCHEMA: "Clip.2",
			name,
			source_range: range(source, length),
			media_references: { DEFAULT_MEDIA: media },
			active_media_reference_key: "DEFAULT_MEDIA",
		});
		cursor = end;
	}
	if (!children.length) throw new Error("No video to export");
	return {
		OTIO_SCHEMA: "Timeline.1",
		name,
		tracks: {
			OTIO_SCHEMA: "Stack.1",
			children: [{ OTIO_SCHEMA: "Track.1", kind: "Video", name: "Video", children }],
		},
	};
}
