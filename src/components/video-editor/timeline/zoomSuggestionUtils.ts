import {
	type ClipRegion,
	type CursorTelemetryPoint,
	getClipSourceEndMs,
	getClipSourceStartMs,
	projectClipSourceTime,
	terminalHoldSourceMs,
	type ZoomFocus,
} from "../types";
import { getCursorPressIntervals } from "../videoPlayback/cursorPress";
import { getZoomPresentationTiming, type ZoomPresentationOptions } from "./core/zoomPresentation";
import { detectInteractionCandidates } from "./cursorInteractionCandidates";

export {
	DWELL_MOVE_THRESHOLD,
	detectInteractionCandidates,
	detectZoomDwellCandidates,
	MAX_DWELL_DURATION_MS,
	MIN_DWELL_DURATION_MS,
} from "./cursorInteractionCandidates";

export interface ZoomDwellCandidate {
	centerTimeMs: number;
	focus: ZoomFocus;
	strength: number;
}

export interface CursorInteractionCandidate extends ZoomDwellCandidate {
	endTimeMs?: number;
	kind:
		| "dwell"
		| "click-like"
		| "double-click-like"
		| "text-focus-like"
		| "dropdown-open"
		| "text-selection"
		| "text-field-click";
	source: "explicit" | "heuristic";
}

export interface SuggestedZoomRegion {
	start: number;
	end: number;
	focus: ZoomFocus;
}

export type InteractionZoomSuggestionStatus =
	| "ok"
	| "no-telemetry"
	| "no-interactions"
	| "no-slots";

export interface InteractionZoomSuggestionResult {
	status: InteractionZoomSuggestionStatus;
	suggestions: SuggestedZoomRegion[];
}

/** Max gap between consecutive clicks before they are split into separate zoom clusters. */
export const CLICK_CLUSTER_MERGE_GAP_MS = 2500;

const AUTO_ZOOM_LEAD_IN_MS = 1000;
const AUTO_ZOOM_DELAY_MS = 500;
const MIN_AUTO_ZOOM_LEAD_MS = AUTO_ZOOM_LEAD_IN_MS - AUTO_ZOOM_DELAY_MS;

const EXPLICIT_CLICK_TYPES = new Set<NonNullable<CursorTelemetryPoint["interactionType"]>>([
	"click",
	"double-click",
	"right-click",
	"middle-click",
]);

function isExplicitClickType(
	interactionType: CursorTelemetryPoint["interactionType"],
): interactionType is NonNullable<CursorTelemetryPoint["interactionType"]> {
	return typeof interactionType === "string" && EXPLICIT_CLICK_TYPES.has(interactionType);
}

function normalizeTelemetrySample(
	sample: CursorTelemetryPoint,
	totalMs: number,
): CursorTelemetryPoint {
	return {
		timeMs: Math.max(0, Math.min(sample.timeMs, totalMs)),
		cx: Math.max(0, Math.min(sample.cx, 1)),
		cy: Math.max(0, Math.min(sample.cy, 1)),
		interactionType: sample.interactionType,
		...(sample.mouseButton ? { mouseButton: sample.mouseButton } : {}),
		cursorType: sample.cursorType,
		...(typeof sample.cursorVisible === "boolean"
			? { cursorVisible: sample.cursorVisible }
			: {}),
	};
}

function applyCursorTypeInRange(
	samples: CursorTelemetryPoint[],
	startMs: number,
	endMs: number,
	cursorType: NonNullable<CursorTelemetryPoint["cursorType"]>,
) {
	for (const sample of samples) {
		if (sample.timeMs < startMs || sample.timeMs > endMs) continue;
		if (!sample.cursorType) {
			sample.cursorType = cursorType;
		}
	}
}

export function normalizeCursorTelemetry(
	telemetry: CursorTelemetryPoint[],
	totalMs: number,
): CursorTelemetryPoint[] {
	const normalized = [...telemetry]
		.filter(
			(sample) =>
				Number.isFinite(sample.timeMs) &&
				Number.isFinite(sample.cx) &&
				Number.isFinite(sample.cy),
		)
		.sort((a, b) => a.timeMs - b.timeMs)
		.map((sample) => normalizeTelemetrySample(sample, totalMs));

	const interactions = detectInteractionCandidates(normalized, totalMs);
	for (const candidate of interactions) {
		if (candidate.kind === "text-selection") {
			applyCursorTypeInRange(
				normalized,
				candidate.centerTimeMs - 140,
				candidate.centerTimeMs + 1200,
				"text",
			);
			continue;
		}

		if (candidate.kind === "text-field-click" || candidate.kind === "text-focus-like") {
			applyCursorTypeInRange(
				normalized,
				candidate.centerTimeMs - 100,
				candidate.centerTimeMs + 900,
				"text",
			);
			continue;
		}
	}

	for (const { down: sample, up: mouseUp } of getCursorPressIntervals(normalized, totalMs)) {
		if (sample.interactionType !== "click" && sample.interactionType !== "double-click") {
			continue;
		}

		if (!mouseUp) {
			continue;
		}

		const dragDuration = mouseUp.timeMs - sample.timeMs;
		const dragDistance = Math.hypot(mouseUp.cx - sample.cx, mouseUp.cy - sample.cy);
		if (dragDuration >= 160 && dragDistance > 0.015) {
			const isTextDrag =
				Math.abs(mouseUp.cx - sample.cx) > Math.abs(mouseUp.cy - sample.cy) * 1.8;
			applyCursorTypeInRange(
				normalized,
				sample.timeMs,
				mouseUp.timeMs,
				isTextDrag ? "text" : "closed-hand",
			);
		}
	}

	return normalized;
}

/** Group nearby press intervals and retain the strongest click as the focus. */
function buildClickClusters(clicks: CursorInteractionCandidate[]) {
	const clusters: Array<{
		firstClickMs: number;
		lastClickMs: number;
		releaseMs: number;
		strongest: CursorInteractionCandidate;
	}> = [];
	for (const click of [...clicks].sort((a, b) => a.centerTimeMs - b.centerTimeMs)) {
		const clickMs = click.centerTimeMs;
		const releaseMs = click.endTimeMs ?? clickMs;
		const cluster = clusters[clusters.length - 1];
		if (!cluster || clickMs - cluster.releaseMs > CLICK_CLUSTER_MERGE_GAP_MS) {
			clusters.push({
				firstClickMs: clickMs,
				lastClickMs: clickMs,
				releaseMs,
				strongest: click,
			});
			continue;
		}
		cluster.lastClickMs = clickMs;
		cluster.releaseMs = Math.max(cluster.releaseMs, releaseMs);
		if (click.strength > cluster.strongest.strength) cluster.strongest = click;
	}
	return clusters;
}

export function buildInteractionZoomSuggestions(params: {
	cursorTelemetry: CursorTelemetryPoint[];
	/** Telemetry uses recording time; zoom blocks use the edited timeline. */
	clipRegions?: ClipRegion[];
	totalMs: number;
	reservedSpans?: Array<{ start: number; end: number }>;
	motion?: ZoomPresentationOptions;
}): InteractionZoomSuggestionResult {
	const { cursorTelemetry, clipRegions = [], totalMs, reservedSpans = [], motion } = params;

	if (totalMs <= 0) {
		return { status: "no-slots", suggestions: [] };
	}

	const normalizedSamples = normalizeCursorTelemetry(
		cursorTelemetry,
		clipRegions.length > 0 ? Number.MAX_SAFE_INTEGER : totalMs,
	);
	if (normalizedSamples.length === 0) {
		return { status: "no-telemetry", suggestions: [] };
	}

	if (
		normalizedSamples.length === 1 &&
		!isExplicitClickType(normalizedSamples[0].interactionType)
	) {
		return { status: "no-telemetry", suggestions: [] };
	}

	// Only use explicit click events (uiohook telemetry) – ignore dwell heuristics
	const recordingEndMs =
		clipRegions.length > 0
			? Math.max(
					normalizedSamples[normalizedSamples.length - 1].timeMs,
					// A known button with no release stays down through the final held frame.
					...clipRegions.map((clip) => {
						const heldEnd = terminalHoldSourceMs(clip);
						const end = getClipSourceEndMs(clip);
						return heldEnd === undefined ? end : Math.max(end, heldEnd + 1);
					}),
				)
			: totalMs;
	const clickCandidates = detectInteractionCandidates(normalizedSamples, recordingEndMs).filter(
		(candidate) => candidate.source === "explicit",
	);

	if (clickCandidates.length === 0) {
		return { status: "no-interactions", suggestions: [] };
	}

	// Project each retained source interval separately. A removed click must not be
	// snapped onto a cut, and duplicated/reordered source gets its own interactions.
	const groups =
		clipRegions.length > 0
			? [...clipRegions]
					.sort((a, b) => a.startMs - b.startMs)
					.map((clip) => {
						const sourceStart = getClipSourceStartMs(clip);
						const sourceEnd = getClipSourceEndMs(clip);
						const heldEnd = terminalHoldSourceMs(clip);
						const candidates = clickCandidates.flatMap((candidate) => {
							const end = candidate.endTimeMs ?? candidate.centerTimeMs;
							// At high speeds a hold can round to the end before the nominal source out-point.
							const pastClip =
								heldEnd === undefined
									? candidate.centerTimeMs >= sourceEnd
									: candidate.centerTimeMs > heldEnd;
							if (
								pastClip ||
								end < sourceStart ||
								(end === sourceStart && candidate.centerTimeMs < sourceStart)
							)
								return [];
							return [
								{
									...candidate,
									centerTimeMs: projectClipSourceTime(
										Math.max(candidate.centerTimeMs, sourceStart),
										clip,
									),
									endTimeMs:
										heldEnd !== undefined && end > heldEnd
											? clip.endMs
											: projectClipSourceTime(Math.min(end, sourceEnd), clip),
								},
							];
						});
						return {
							candidates,
							start: Math.max(0, clip.startMs),
							end: Math.min(totalMs, clip.endMs),
						};
					})
			: [{ candidates: clickCandidates, start: 0, end: totalMs }];
	if (!groups.some(({ candidates }) => candidates.length > 0)) {
		return { status: "no-interactions", suggestions: [] };
	}

	const { entryMs, exitMs, zoomInDurationMs } = getZoomPresentationTiming(motion);
	const leadInMs = Math.max(AUTO_ZOOM_LEAD_IN_MS, entryMs);
	const blocks: Array<{ region: SuggestedZoomRegion; latestEnd: number }> = [];

	for (const group of groups) {
		const clusters = buildClickClusters(group.candidates).filter(
			({ firstClickMs, releaseMs }) =>
				!reservedSpans.some((span) => firstClickMs < span.end && releaseMs >= span.start),
		);
		for (const [index, cluster] of clusters.entries()) {
			const { firstClickMs, lastClickMs, releaseMs, strongest } = cluster;
			// Use the preset's nominal entry duration for the pause. The block
			// separately accounts for the full spring settling time on both ramps.
			const holdUntil = Math.max(lastClickMs + zoomInDurationMs, releaseMs);
			const previous = blocks[blocks.length - 1]?.region;
			let start = Math.max(
				group.start,
				Math.floor(firstClickMs - leadInMs),
				previous?.end ?? 0,
			);
			let limit = group.end;
			for (const span of reservedSpans) {
				if (span.end <= firstClickMs) start = Math.max(start, span.end);
				if (span.start > releaseMs) limit = Math.min(limit, span.start);
			}

			// Give the current exit room, while leaving a lead-in for the next click.
			let end = Math.min(limit, Math.ceil(holdUntil + exitMs));
			const next = clusters[index + 1];
			if (next) {
				end = Math.min(end, Math.max(releaseMs, Math.floor(next.firstClickMs - leadInMs)));
			}
			start = Math.ceil(start);
			end = Math.floor(end);
			if (end <= start) continue;
			// Keep at least half a second of anticipation where the cut allows it.
			const leadSlack = Math.max(0, Math.floor(firstClickMs - start - MIN_AUTO_ZOOM_LEAD_MS));
			blocks.push({
				region: { start, end, focus: strongest.focus },
				latestEnd: Math.min(Math.floor(limit), end + leadSlack),
			});
		}
	}

	if (blocks.length === 0) {
		return { status: "no-slots", suggestions: [] };
	}

	// Move whole blocks, last to first, so adjacent zooms can move together.
	// A cut or manual zoom limits the delay without shortening either ramp.
	blocks.sort((a, b) => a.region.start - b.region.start);
	let nextStart = totalMs;
	for (let i = blocks.length - 1; i >= 0; i--) {
		const { region, latestEnd } = blocks[i];
		const delay = Math.min(AUTO_ZOOM_DELAY_MS, Math.min(latestEnd, nextStart) - region.end);
		region.start += delay;
		region.end += delay;
		nextStart = region.start;
	}
	const suggestions = blocks.map(({ region }) => region);

	return { status: "ok", suggestions };
}
