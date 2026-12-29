/** A stretch of the output timeline whose footage plays at `speed`. */
export interface TimelineSpeedSpan {
	startMs: number;
	endMs: number;
	speed: number;
}

/** A run of an audio region that reads its file at one constant rate. */
export interface AudioRegionPlaybackSegment {
	timelineStartMs: number;
	timelineEndMs: number;
	/** Position in the audio file that plays at `timelineStartMs`. */
	audioOffsetMs: number;
	speed: number;
}

function safeSpeed(speed: number): number {
	return Number.isFinite(speed) && speed > 0 ? speed : 1;
}

/**
 * Imported audio is independent of the footage and plays at 1x. Only a region that opts in
 * with `matchClipSpeed` reads its file at the speed of the footage under each part of it;
 * gaps and time beyond the footage stay at 1x.
 */
export function buildAudioRegionPlaybackSegments(
	region: { startMs: number; endMs: number; matchClipSpeed?: boolean },
	speedSpans: TimelineSpeedSpan[],
): AudioRegionPlaybackSegment[] {
	const { startMs, endMs } = region;
	if (!(endMs > startMs)) return [];
	if (!region.matchClipSpeed) {
		return [{ timelineStartMs: startMs, timelineEndMs: endMs, audioOffsetMs: 0, speed: 1 }];
	}

	// Timeline clips normally arrive in order. Walk them once, filling gaps at 1x.
	const ordered = speedSpans.some((span, i) => i > 0 && span.startMs < speedSpans[i - 1].startMs)
		? [...speedSpans].sort((a, b) => a.startMs - b.startMs)
		: speedSpans;
	const segments: AudioRegionPlaybackSegment[] = [];
	let audioOffsetMs = 0;
	let cursor = startMs;
	const append = (until: number, speed: number) => {
		if (until <= cursor) return;
		const previous = segments[segments.length - 1];
		if (previous?.speed === speed) previous.timelineEndMs = until;
		else segments.push({ timelineStartMs: cursor, timelineEndMs: until, audioOffsetMs, speed });
		audioOffsetMs += (until - cursor) * speed;
		cursor = until;
	};
	for (const span of ordered) {
		if (span.startMs >= endMs) break;
		if (!(span.endMs > cursor && span.endMs > span.startMs)) continue;
		append(span.startMs, 1);
		append(Math.min(endMs, span.endMs), safeSpeed(span.speed));
		if (cursor >= endMs) break;
	}
	append(endMs, 1);
	return segments;
}

/** Where the audio file should be, and how fast it should play, at a timeline time. */
export function getAudioRegionPlaybackPosition(
	segments: AudioRegionPlaybackSegment[],
	timeMs: number,
): { audioOffsetMs: number; speed: number } | null {
	const segment = segments.find(
		(candidate) => timeMs >= candidate.timelineStartMs && timeMs < candidate.timelineEndMs,
	);
	if (!segment) return null;
	return {
		audioOffsetMs: segment.audioOffsetMs + (timeMs - segment.timelineStartMs) * segment.speed,
		speed: segment.speed,
	};
}

/** Map a timeline edge to the corresponding point in the imported file.
 * Walk backwards on extension so the handle stops at the first available sample.
 */
export function mapAudioRegionEdge(
	region: { startMs: number; sourceStartMs?: number; matchClipSpeed?: boolean },
	timeMs: number,
	spans: TimelineSpeedSpan[],
) {
	let sourceMs = region.sourceStartMs ?? 0;
	const extending = timeMs < region.startMs;
	if (!region.matchClipSpeed || (extending && sourceMs === 0)) {
		const timelineMs = Math.max(timeMs, region.startMs - sourceMs);
		return { timelineMs, sourceMs: sourceMs + timelineMs - region.startMs };
	}
	const segments = buildAudioRegionPlaybackSegments(
		{
			startMs: Math.min(timeMs, region.startMs),
			endMs: Math.max(timeMs, region.startMs),
			matchClipSpeed: true,
		},
		spans,
	);
	if (extending) segments.reverse();
	for (const { timelineStartMs, timelineEndMs, speed } of segments) {
		const consumed = (timelineEndMs - timelineStartMs) * speed;
		if (extending && consumed > sourceMs) {
			// Timeline handles use whole milliseconds. Keep any fractional source remainder.
			const availableMs = Math.floor(sourceMs / speed);
			return {
				timelineMs: timelineEndMs - availableMs,
				sourceMs: sourceMs - availableMs * speed,
			};
		}
		sourceMs += extending ? -consumed : consumed;
	}
	return { timelineMs: timeMs, sourceMs };
}
