import type { buildExportRenderOptions } from "../export/buildExportRenderOptions";
import { getZoomPresentationTiming } from "../timeline/core/zoomPresentation";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";

type Scene = ReturnType<typeof buildExportRenderOptions>;
type Range = { startMs: number; endMs: number; count: number };

export function evenSamples({ startMs, endMs, count }: Range) {
	return Array.from({ length: count }, (_, i) =>
		Math.floor(startMs + ((i + 0.5) * (endMs - startMs)) / count),
	);
}

export function reviewTimeline(scene: Scene, totalMs: number, range: Range) {
	const { startMs, endMs, count } = range;
	const { entryMs, exitMs } = getZoomPresentationTiming(scene);
	const suggestionInput = {
		cursorTelemetry: scene.cursorTelemetry,
		clipRegions: scene.clipRegions,
		totalMs,
		motion: scene,
	};
	const suggestions = scene.portraitMouseFollow
		? []
		: buildInteractionZoomSuggestions(suggestionInput).suggestions;
	const candidates = new Set<number>();
	const add = (ms: number) => {
		const t = Math.round(ms);
		if (t >= startMs && t < endMs) candidates.add(t);
	};
	const zooms = (scene.portraitMouseFollow ? [] : scene.zoomRegions)
		.filter((z) => z.startMs < endMs && z.endMs > startMs)
		.sort((a, b) => a.startMs - b.startMs);
	const findings = [];
	let longest: (typeof zooms)[number] | undefined;
	for (const z of zooms) {
		const duration = z.endMs - z.startMs;
		add(z.startMs + Math.min(duration, entryMs) / 2);
		add((z.startMs + z.endMs) / 2);
		add(z.endMs - Math.min(duration, exitMs) / 2);
		if (duration < entryMs + exitMs)
			findings.push({
				issue: "short_zoom_transition",
				id: z.id,
				startMs: z.startMs,
				durationMs: duration,
				nominalMs: entryMs + exitMs,
			});
		if (longest && longest.endMs > z.startMs)
			findings.push({
				issue: "overlapping_zooms",
				id: z.id,
				previous: longest.id,
				startMs: z.startMs,
			});
		if (!longest || z.endMs > longest.endMs) longest = z;
		if (z.mode === "auto") {
			// Reuse the editor's click clustering, speed projection, cut boundaries
			// and delayed release. Manual zooms have no click timing constraint.
			const overlaps = (s: (typeof suggestions)[number]) =>
				s.start < z.endMs && s.end > z.startMs;
			const early = (s: (typeof suggestions)[number]) =>
				z.startMs < s.start - 50 || z.endMs < s.end - 50;
			let reference = suggestions.find(overlaps);
			// Only recompute candidate warnings. Rebuilding the cursor clusters for
			// every correctly timed zoom would repeatedly scan the full recording.
			if (reference && early(reference) && scene.zoomRegions.length > 1) {
				reference = buildInteractionZoomSuggestions({
					...suggestionInput,
					reservedSpans: scene.zoomRegions
						.filter((other) => other !== z)
						.map((other) => ({ start: other.startMs, end: other.endMs }))
						.sort((a, b) => a.start - b.start),
				}).suggestions.find(overlaps);
			}
			if (reference && early(reference))
				findings.push({
					issue: "early_auto_zoom_boundary",
					id: z.id,
					startMs: z.startMs,
					endMs: z.endMs,
					suggestedStartMs: reference.start,
					suggestedEndMs: reference.end,
				});
		}
	}
	const overlays = scene.annotationRegions.filter((a) => a.startMs < endMs && a.endMs > startMs);
	for (const a of overlays) {
		const begin = Math.max(a.startMs, startMs),
			end = Math.min(a.endMs, endMs);
		add(Math.floor((begin + end) / 2));
		// Midpoints of long overlays alone can miss a short intersecting one.
		const other = overlays.find((b) => b !== a && b.startMs < end && b.endMs > begin);
		if (other)
			add(Math.floor((Math.max(begin, other.startMs) + Math.min(end, other.endMs)) / 2));
	}
	for (const ms of evenSamples(range)) if (candidates.size < count) add(ms);
	const ordered = [...candidates].sort((a, b) => a - b);
	const timesMs =
		ordered.length <= count
			? ordered
			: ordered.filter(
					(_, i) =>
						Math.floor(((i + 1) * count) / ordered.length) !==
						Math.floor((i * count) / ordered.length),
				);
	return {
		timesMs,
		zoomCount: zooms.length,
		overlayCount: overlays.length,
		candidateCount: ordered.length,
		findings,
	};
}

type Box = { id: string; x: number; y: number; width: number; height: number };
function coverage(a: Box, b: Omit<Box, "id">) {
	const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
	const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	return Math.round((100 * Math.max(0, w) * Math.max(0, h)) / (a.width * a.height));
}

// Bounds are in rendered pixels (after crop, zoom, motion and text layout).
// Bounding boxes cannot prove that glyphs or transparent pixels are obscured.
export function reviewBounds(boxes: Box[], width: number, height: number, timeMs: number) {
	const findings = [];
	for (const [i, box] of boxes.entries()) {
		if (box.width <= 0 || box.height <= 0) continue;
		const visiblePercent = coverage(box, { x: 0, y: 0, width, height });
		if (visiblePercent < 90)
			findings.push({ issue: "clipped_overlay", timeMs, id: box.id, visiblePercent });
		for (let j = i + 1; j < boxes.length; j++) {
			const coveredPercent = coverage(box, boxes[j]);
			if (coveredPercent >= 25)
				findings.push({
					issue: "possible_occlusion",
					timeMs,
					id: box.id,
					by: boxes[j].id,
					coveredPercent,
				});
			if (findings.length >= 40) return findings;
		}
	}
	return findings;
}
