import type { AnnotationMotion } from "../annotationMotion";
import { packClipSequence, retainedMotion, rippleRegions } from "../clipSequence";
import { withSourceEnd } from "../clipSpanChange";
import type { EditorHistorySnapshot } from "../editorHistory";
import {
	type ClipRegion,
	getClipSourceEndMs,
	getClipSourceStartMs,
	sortClipRegions,
} from "../types";

export type RetakeRange = { startMs: number; endMs: number };
export type SequenceSnapshot = Pick<
	EditorHistorySnapshot,
	| "clipRegions"
	| "zoomRegions"
	| "annotationRegions"
	| "audioRegions"
	| "sourceAudioTrackSettingsByClip"
>;

export function checkRange(range: RetakeRange, clips: ClipRegion[]) {
	const { startMs, endMs } = range;
	if (
		!Number.isSafeInteger(startMs) ||
		!Number.isSafeInteger(endMs) ||
		startMs < 0 ||
		startMs >= endMs ||
		endMs > Math.max(...clips.map((c) => c.endMs))
	)
		throw new Error("Choose a nonempty interval inside the timeline.");
}

// Build the entire replacement before accepting imported media. The old source
// stays addressable in the combined recording, so undo can restore old trims.
export function planRetake(
	before: SequenceSnapshot,
	range: RetakeRange,
	replacement: ClipRegion,
	original?: ClipRegion,
): SequenceSnapshot {
	checkRange(range, before.clipRegions);
	const { startMs, endMs } = range;
	const duration = replacement.endMs - replacement.startMs;
	if (!Number.isSafeInteger(duration) || duration <= 0)
		throw new Error("Invalid replacement duration.");
	const delta = duration - (endMs - startMs);
	const left: ClipRegion[] = [];
	const right: ClipRegion[] = [];
	const settings = { ...before.sourceAudioTrackSettingsByClip };
	for (const clip of sortClipRegions(before.clipRegions)) {
		if (clip.endMs <= startMs) {
			left.push(clip);
			continue;
		}
		if (clip.startMs >= endMs) {
			right.push(clip);
			continue;
		}
		const keepLeft = clip.startMs < startMs;
		const sourceStart = getClipSourceStartMs(clip);
		const sourceEnd = Math.min(getClipSourceEndMs(clip), clip.sourceMaxMs ?? Infinity);
		function validateFragment(fragment: ClipRegion) {
			const start = getClipSourceStartMs(fragment);
			const end = getClipSourceEndMs(fragment);
			if (start < sourceStart || end > sourceEnd || start >= end)
				throw new Error("Retake leaves an invalid source interval. Adjust the cut.");
			return withSourceEnd(fragment, end);
		}
		if (keepLeft) left.push(validateFragment({ ...clip, endMs: startMs }));
		if (clip.endMs > endMs) {
			const id = keepLeft ? "clip-" + crypto.randomUUID() : clip.id;
			right.push(
				validateFragment({
					...clip,
					id,
					startMs: endMs,
					sourceStartMs: Math.round(sourceStart + (endMs - clip.startMs) * clip.speed),
				}),
			);
			if (keepLeft && settings[clip.id]) settings[id] = { ...settings[clip.id] };
		} else if (!keepLeft) delete settings[clip.id];
	}
	const clipRegions = packClipSequence([...left, replacement, ...right]);
	const mix = original && before.sourceAudioTrackSettingsByClip[original.id];
	if (mix) settings[replacement.id] = { ...mix };
	function effects<
		T extends { id: string; startMs: number; endMs: number; motion?: AnnotationMotion },
	>(items: T[], prefix: string) {
		// Trim retained effects at both cuts; no old zoom should run on a new take.
		const result: T[] = [];
		for (const item of items) {
			const hasLeft = item.startMs < startMs;
			if (hasLeft) result.push({ ...item, endMs: Math.min(item.endMs, startMs) });
			if (item.endMs > endMs)
				result.push({
					...item,
					...(item.motion && {
						motion: retainedMotion(item.motion, Math.max(0, endMs - item.startMs)),
					}),
					id: hasLeft ? prefix + crypto.randomUUID() : item.id,
					startMs: Math.max(item.startMs, endMs) + delta,
					endMs: item.endMs + delta,
				});
		}
		if (original) {
			const copies = rippleRegions(
				items,
				[original],
				[{ ...clipRegions[left.length], id: original.id }],
			);
			for (const copy of copies) result.push({ ...copy, id: prefix + crypto.randomUUID() });
		}
		return result.sort((a, b) => a.startMs - b.startMs);
	}
	return {
		clipRegions,
		zoomRegions: effects(before.zoomRegions, "zoom-"),
		annotationRegions: effects(before.annotationRegions, "annotation-"),
		sourceAudioTrackSettingsByClip: settings,
		// Imported tracks keep their original duration, unlike source audio.
		audioRegions: before.audioRegions.map((a) => {
			if (a.startMs < startMs) return a;
			const shift =
				a.startMs >= endMs
					? delta
					: Math.round(((a.startMs - startMs) * delta) / (endMs - startMs));
			return { ...a, startMs: a.startMs + shift, endMs: a.endMs + shift };
		}),
	};
}
