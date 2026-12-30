import {
	type AnnotationRegion,
	type ClipRegion,
	type CropRegion,
	getClipPlaybackSections,
	getClipSourceStartMs,
	getSafeClipSpeed,
	projectClipTimelineTime,
} from "../types";

// Keys use elapsed source milliseconds. The base box remains editable, independently
// of the motion samples, and clip edits adjust only the time mapping.
interface MaskKey {
	atMs: number;
	dx: number;
	dy: number;
	width: number;
	height: number;
}
export interface MaskClock {
	/** Relative to this mask. Older holds omit rateScale and always stand still. */
	holds?: { startMs: number; endMs: number; rateScale?: number; jumpMs?: number }[];
	offsetMs: number;
	rate: number;
}

export interface MaskTrack extends MaskClock {
	keys: MaskKey[];
}

type MaskArea = Pick<AnnotationRegion, "position" | "size" | "startMs" | "endMs"> & {
	maskTrack: MaskTrack;
	/** A detection ending at hold entry excludes the stopped clock value. */
	endExclusive?: boolean;
};

// Area times are relative to the block, not the project. Its clock keeps them
// pinned to the right footage when the block is trimmed or a clip is retimed.
export interface MaskGroup extends MaskClock {
	areas: MaskArea[];
	scanCrop?: CropRegion;
}

export function maskSourceTime(clip: ClipRegion, timeMs: number) {
	if (clip.freezeFrames?.length) {
		const section = getClipPlaybackSections([clip]).find(
			(s) => s.startMs <= timeMs && timeMs < s.endMs,
		);
		if (section)
			return getClipSourceStartMs(section) + (timeMs - section.startMs) * section.speed;
	}
	return projectClipTimelineTime(timeMs, clip);
}

// Use the same fitted sections as playback. A rounded hold at 13 ms can display
// source 100 ms at 8x, so multiplying by the nominal speed would expose pixels.
export function maskTimingSections(clip: ClipRegion) {
	if (!clip.freezeFrames?.length) return [];
	const speed = getSafeClipSpeed(clip);
	const sections = getClipPlaybackSections([clip]);
	const timing: NonNullable<MaskClock["holds"]> = [];
	for (const [index, section] of sections.entries()) {
		if (section.speed === speed) continue;
		// At high speeds two distinct held frames can round to adjacent spans.
		const previous = sections[index - 1];
		const jumpMs =
			previous?.speed === 0 && section.speed === 0
				? (getClipSourceStartMs(section) - getClipSourceStartMs(previous)) / speed
				: 0;
		timing.push({
			startMs: section.startMs,
			endMs: section.endMs,
			...(section.speed && { rateScale: section.speed / speed }),
			...(jumpMs && { jumpMs }),
		});
	}
	return timing;
}

export function relativeMaskSections(
	sections: NonNullable<MaskClock["holds"]>,
	startMs: number,
	endMs: number,
) {
	return (
		sections
			// A jump applies at the instant the next hold starts. At the group
			// boundary it separates the preceding held frame from the excluded one.
			.filter(
				(s) =>
					s.endMs > startMs && (s.startMs < endMs || (s.startMs === endMs && s.jumpMs)),
			)
			.map((s) => ({ ...s, startMs: s.startMs - startMs, endMs: s.endMs - startMs }))
	);
}

function validClock(clock: MaskClock) {
	if (
		clock.holds !== undefined &&
		(!Array.isArray(clock.holds) ||
			!clock.holds.every(
				(span, i, holds) =>
					Number.isFinite(span?.startMs) &&
					Number.isFinite(span?.endMs) &&
					span.endMs > span.startMs &&
					(span.jumpMs === undefined ||
						(Number.isFinite(span.jumpMs) && span.jumpMs > 0)) &&
					(span.rateScale === undefined ||
						(Number.isFinite(span.rateScale) && span.rateScale > 0)) &&
					(i === 0 || span.startMs >= holds[i - 1].endMs),
			))
	)
		return false;
	return Number.isFinite(clock.offsetMs) && Number.isFinite(clock.rate) && clock.rate > 0;
}

export function advanceMaskClock<T extends MaskClock>(clock: T, elapsedMs: number, rate = 1): T {
	return {
		...clock,
		offsetMs: maskElapsed(clock, 0, elapsedMs),
		...(clock.holds && {
			holds: clock.holds.map((h) => ({
				...h,
				...(h.jumpMs && { jumpMs: h.jumpMs / rate }),
				startMs: (h.startMs - elapsedMs) / rate,
				endMs: (h.endMs - elapsedMs) / rate,
			})),
		}),
		rate: clock.rate * rate,
	};
}

export function maskElapsed(clock: MaskClock, startMs: number, timeMs: number) {
	const elapsed = timeMs - startMs;
	let moving = elapsed;
	for (const { startMs: start, endMs: end, rateScale = 0, jumpMs = 0 } of clock.holds ?? []) {
		// A leading trim can put the origin inside a hold.
		const overlap = Math.min(end, Math.max(start, elapsed)) - Math.min(end, Math.max(start, 0));
		moving += overlap * (rateScale - 1);
		if (jumpMs) moving += jumpMs * (Number(elapsed >= start) - Number(0 >= start));
	}
	return clock.offsetMs + moving * clock.rate;
}

export function readMaskGroup(group: MaskGroup): MaskGroup {
	if (!validClock(group) || !Array.isArray(group.areas) || !group.areas.length)
		throw new Error("Invalid mask group");
	const areas = group.areas.map((area) => {
		const maskTrack = readMaskTrack(area?.maskTrack);
		if (
			!maskTrack ||
			![
				area.startMs,
				area.endMs,
				area.position?.x,
				area.position?.y,
				area.size?.width,
				area.size?.height,
			].every(Number.isFinite) ||
			area.startMs < 0 ||
			area.endMs <= area.startMs ||
			area.size.width <= 0 ||
			area.size.height <= 0
		)
			throw new Error("Invalid mask area");
		return { ...area, maskTrack };
	});
	const scanCrop = group.scanCrop;
	if (scanCrop !== undefined) {
		if (
			!scanCrop ||
			![scanCrop.x, scanCrop.y, scanCrop.width, scanCrop.height].every(Number.isFinite) ||
			scanCrop.x < 0 ||
			scanCrop.y < 0 ||
			scanCrop.width <= 0 ||
			scanCrop.height <= 0 ||
			scanCrop.x + scanCrop.width > 1.000001 ||
			scanCrop.y + scanCrop.height > 1.000001
		)
			throw new Error("Invalid mask scan crop");
	}
	return {
		offsetMs: group.offsetMs,
		rate: group.rate,
		...(group.holds && { holds: group.holds }),
		areas,
		...(scanCrop && { scanCrop }),
	};
}

export function readMaskTrack(track: MaskTrack): MaskTrack | undefined {
	if (
		!track ||
		!validClock(track) ||
		!Array.isArray(track.keys) ||
		!track.keys.length ||
		track.keys.length > 864_100
	)
		return;
	let last = -1;
	const keys: MaskKey[] = [];
	for (const key of track.keys) {
		if (!key) return;
		const { atMs, dx, dy, width, height } = key;
		if (
			![atMs, dx, dy, width, height].every(Number.isFinite) ||
			atMs < 0 ||
			atMs <= last ||
			Math.abs(dx) > 100 ||
			Math.abs(dy) > 100 ||
			width <= 0 ||
			height <= 0 ||
			width > 101 ||
			height > 101
		)
			return;
		keys.push({ atMs, dx, dy, width, height });
		last = atMs;
	}
	return {
		offsetMs: track.offsetMs,
		rate: track.rate,
		...(track.holds && { holds: track.holds }),
		keys,
	};
}

export function trackedMask(
	base: CropRegion,
	samples: (CropRegion & { timeMs: number })[],
	startMs: number,
	rate: number,
) {
	// Keep both ends of a stationary interval for exact interpolation.
	const distinct = samples.filter((s, i) => {
		const same = (o: typeof s | undefined) =>
			o && s.x === o.x && s.y === o.y && s.width === o.width && s.height === o.height;
		return !same(samples[i - 1]) || !same(samples[i + 1]);
	});
	const maskTrack = readMaskTrack({
		offsetMs: 0,
		rate,
		keys: distinct.map((sample) => ({
			atMs: sample.timeMs - startMs,
			dx: (sample.x - base.x) * 100,
			dy: (sample.y - base.y) * 100,
			width: sample.width / base.width,
			height: sample.height / base.height,
		})),
	});
	if (!maskTrack) throw new Error("Invalid mask track");
	return {
		position: { x: base.x * 100, y: base.y * 100 },
		size: { width: base.width * 100, height: base.height * 100 },
		maskTrack,
	};
}

export function maskAtTime(region: AnnotationRegion, timeMs: number): AnnotationRegion {
	const track = region.maskTrack;
	if (region.type !== "blur" || !track) return region;
	const { keys } = track;
	const elapsed = maskElapsed(track, region.startMs, timeMs);
	let lo = 0,
		hi = keys.length - 1;
	while (lo + 1 < hi) {
		const mid = (hi + lo) >>> 1;
		if (keys[mid].atMs <= elapsed) lo = mid;
		else hi = mid;
	}
	const a = keys[lo],
		b = keys[hi];
	const t = a === b ? 0 : Math.min(1, Math.max(0, (elapsed - a.atMs) / (b.atMs - a.atMs)));
	const mix = (from: number, to: number) => from + (to - from) * t;
	return {
		...region,
		position: {
			x: region.position.x + mix(a.dx, b.dx),
			y: region.position.y + mix(a.dy, b.dy),
		},
		size: {
			width: region.size.width * mix(a.width, b.width),
			height: region.size.height * mix(a.height, b.height),
		},
	};
}
