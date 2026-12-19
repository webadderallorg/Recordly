type Kind = "text" | "faces";
type Box = { x: number; y: number; width: number; height: number };
type Detection = Box & { kind: Kind; key?: string };
export type DetectionFrame = { timeMs: number; boxes: Detection[] };
export type DetectedRun = {
	kind: Kind;
	samples: Array<Box & { timeMs: number }>;
	startMs: number;
	endMs: number;
};

const intervalMs = 100;
type Candidate = { box: Detection; run: DetectedRun };
type Groups = Map<string, Candidate[]>;
type Match = { box: Detection; padded: Box; run?: DetectedRun };

function paddedBounds({ x, y, width, height, kind }: Detection): Box | undefined {
	if (
		![x, y, width, height].every(Number.isFinite) ||
		width <= 0 ||
		height <= 0 ||
		x >= 1 ||
		y >= 1 ||
		x + width <= 0 ||
		y + height <= 0
	)
		return;
	const margin = kind === "faces" ? 0.16 : 0.025;
	const dx = Math.max(0.005, width * margin);
	const dy = Math.max(0.0075, height * margin);
	// Persisted dimensions cannot be smaller than one percent of the recording.
	const left = Math.min(0.99, Math.max(0, x - dx));
	const top = Math.min(0.99, Math.max(0, y - dy));
	return {
		x: left,
		y: top,
		width: Math.max(0.01, Math.min(1, x + width + dx) - left),
		height: Math.max(0.01, Math.min(1, y + height + dy) - top),
	};
}

function identity(box: Detection) {
	return box.kind === "text" ? "text:" + (box.key ?? "") : box.kind;
}

function centerY(box: Box) {
	return box.y + box.height / 2;
}

// Unique OCR matches provide a scroll estimate for repeated labels, including
// when one copy exits the viewport and another appears at the opposite edge.
function scrollOffset(previous: Groups, boxes: Detection[]) {
	const seen = new Map<string, number | null>();
	for (const box of boxes) {
		if (box.kind !== "text" || !box.key) continue;
		const group = previous.get(identity(box));
		if (group?.length !== 1) continue;
		seen.set(box.key, seen.has(box.key) ? null : centerY(box) - centerY(group[0].box));
	}
	const offsets = [...seen.values()].filter((v) => v !== null).sort((a, b) => a - b);
	return offsets[Math.floor(offsets.length / 2)] ?? 0;
}

function takeClosest(group: Candidate[] | undefined, box: Detection, scroll: number) {
	if (!group?.length) return;
	const keyed = box.kind === "text" && !!box.key;
	let best = -1;
	let score = Infinity;
	for (let i = 0; i < group.length; i++) {
		const old = group[i].box;
		const dx = box.x - old.x + (box.width - old.width) / 2;
		const dy = centerY(box) - centerY(old);
		const distance = Math.hypot(dx, dy);
		// A hash can survive rapid scrolling. Unidentified detections require
		// local motion, so a new face across the screen starts its own run.
		if (distance > (keyed ? 0.55 : Math.max(0.08, Math.min(0.25, old.width, old.height))))
			continue;
		const sizeDelta = Math.abs(box.width - old.width) + Math.abs(box.height - old.height);
		const error = Math.hypot(dx, dy - (keyed ? scroll : 0)) + sizeDelta / 2;
		if (error < score) {
			best = i;
			score = error;
			if (score === 0) break;
		}
	}
	if (best < 0) return;
	const { run } = group[best];
	group[best] = group[group.length - 1];
	group.pop();
	return run;
}

function hasStrongOverlap(a: Box, b: Box) {
	const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
	const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	return (
		width > 0 &&
		height > 0 &&
		width * height >= Math.max(a.width * a.height, b.width * b.height) / 2
	);
}

// OCR can change its top candidate between samples of the same line. Only
// recover an unambiguous local match after exact identities have been claimed.
function recoverTextMatches(previous: Groups, matches: Match[]) {
	const unmatched = matches.filter(({ box, run }) => !run && box.kind === "text" && box.key);
	if (!unmatched.length) return;
	const oldText = [...previous.values()]
		.flat()
		.filter(({ box }) => box.kind === "text" && box.key);
	const claims = new Map<Candidate, number>();
	const proposed: [Match, Candidate][] = [];
	for (const match of unmatched) {
		let candidate: Candidate | undefined;
		let count = 0;
		for (const old of oldText) {
			if (!hasStrongOverlap(match.box, old.box)) continue;
			claims.set(old, (claims.get(old) ?? 0) + 1);
			candidate = old;
			count++;
		}
		if (count === 1 && candidate) proposed.push([match, candidate]);
	}
	for (const [match, old] of proposed) {
		if (claims.get(old) === 1) match.run = old.run;
	}
}

/** Match ordered 10 Hz source samples within one clip. Only the immediately
 * preceding frame owns candidates. OCR hashes never enter persisted samples. */
export function matchDetections(frames: DetectionFrame[], endMs: number): DetectedRun[] {
	const runs: DetectedRun[] = [];
	let previous: Groups = new Map();
	for (const [i, frame] of frames.entries()) {
		const { timeMs, boxes } = frame;
		const before = frames[i - 1]?.timeMs ?? timeMs;
		if (timeMs - before > intervalMs * 1.5) previous.clear();
		const scroll = scrollOffset(previous, boxes);
		const current: Groups = new Map();
		const matches: Match[] = boxes.flatMap((box) => {
			const padded = paddedBounds(box);
			if (!padded) return [];
			return [{ box, padded, run: takeClosest(previous.get(identity(box)), box, scroll) }];
		});
		recoverTextMatches(previous, matches);
		for (const { box, padded, run: matched } of matches) {
			const key = identity(box);
			let run = matched;
			if (!run) {
				run = {
					kind: box.kind,
					samples: [],
					startMs: Math.max(before, timeMs - intervalMs),
					endMs: timeMs,
				};
				runs.push(run);
			}
			run.samples.push({ ...padded, timeMs });
			// Hold a boundary detection across its unsampled interval. Never
			// interpolate through a missed frame or extend beyond this clip.
			run.endMs = Math.min(endMs, frames[i + 1]?.timeMs ?? endMs, timeMs + intervalMs);
			const group = current.get(key) ?? [];
			group.push({ box, run });
			current.set(key, group);
		}
		previous = current;
	}
	return runs;
}
