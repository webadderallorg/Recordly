import { planClipMerge } from "../clipMerge";
import {
	packClipSequence,
	reorderClipSequence,
	rippleRegionAnchors,
	rippleRegions,
} from "../clipSequence";
import { changeClipSpan, hasSourceFootage } from "../clipSpanChange";
import { planClipSplit } from "../clipSplit";
import { normalizeProjectOverlayRegions } from "../projectOverlayRegionsNormalization";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";
import {
	type AnnotationRegion,
	clampFocusToDepth,
	DEFAULT_AUTO_ZOOM_DEPTH,
	getClipSourceStartMs,
	sortClipRegions,
	type ZoomDepth,
} from "../types";
import { checkRange, planRetake, type RetakeRange } from "./agentBatchRetake";
import {
	commitDraft,
	type Draft,
	type PlannedEdit,
	planStep,
	type TimelineInput,
} from "./agentTimeline";

type Payload<T> = T extends unknown ? Omit<T, "action" | "mediaPath"> : never;
type Step =
	| Payload<Exclude<PlannedEdit, { op: "add_audio" }>>
	| { op: "split"; atMs: number }
	| { op: "trim"; id: string; startMs: number; endMs: number }
	| { op: "mute"; id: string; muted: boolean }
	| { op: "delete_clip"; id: string }
	| { op: "remove_overlay"; id: string }
	| { op: "merge"; ids: string[] }
	| { op: "reorder"; id: string; index: number }
	| { op: "auto_zoom"; depth?: ZoomDepth }
	| { op: "add_overlays"; regions: AnnotationRegion[] };

export type AgentBatchEdit = { action: "batch" } & (
	| { op: "apply"; steps: Step[]; dryRun: boolean }
	| ({ op: "retake"; mediaPath?: string; clipId?: string } & RetakeRange)
);

function plan(draft: Draft, step: Step, { editing, motion }: TimelineInput) {
	const clips = sortClipRegions(draft.clipRegions);
	const end = clips[clips.length - 1].endMs;
	const settings = draft.sourceAudioTrackSettingsByClip;
	switch (step.op) {
		case "auto_zoom": {
			const { suggestions, status } = buildInteractionZoomSuggestions({
				clipRegions: clips,
				totalMs: end,
				cursorTelemetry: editing.cursor.normalizedCursorTelemetry,
				motion,
			});
			if (!suggestions.length) throw new Error("No zooms available. " + status);
			const depth = step.depth ?? DEFAULT_AUTO_ZOOM_DEPTH;
			draft.zoomRegions = suggestions.map(({ start, end, focus }) => ({
				id: "zoom-" + crypto.randomUUID(),
				startMs: Math.round(start),
				endMs: Math.round(end),
				depth,
				focus: clampFocusToDepth(focus, depth),
				focusSpace: "source",
				mode: "auto",
			}));
			return;
		}
		case "remove_overlay": {
			if (!draft.annotationRegions.some((a) => a.id === step.id))
				throw new Error("Unknown overlay.");
			draft.annotationRegions = draft.annotationRegions.filter((a) => a.id !== step.id);
			return;
		}
		case "add_overlays": {
			const added = normalizeProjectOverlayRegions({
				annotationRegions: step.regions,
			}).normalizedAnnotationRegions;
			if (
				!added.length ||
				added.some((r) => r.startMs < 0 || r.endMs > end || r.startMs >= r.endMs)
			)
				throw new Error("Invalid overlay interval.");
			const layer = draft.annotationRegions.reduce(
				(max, r) => Math.max(max, r.zIndex, (r.trackIndex ?? 0) + 1),
				0,
			);
			draft.annotationRegions = [
				...draft.annotationRegions,
				...added.map((a, i) => ({ ...a, zIndex: layer + i + 1, trackIndex: layer + i })),
			];
			return;
		}
		case "split": {
			const split = planClipSplit({
				clipRegions: clips,
				splitMs: step.atMs,
				createId: () => "clip-" + crypto.randomUUID(),
			});
			if (!split) throw new Error("Split inside a clip.");
			const { left, right, targetId } = split;
			draft.clipRegions = clips.flatMap((c) => (c.id === targetId ? [left, right] : [c]));
			draft.zoomRegions = draft.zoomRegions.flatMap((z) =>
				z.startMs < left.endMs && z.endMs > left.endMs
					? [
							{ ...z, endMs: left.endMs },
							{ ...z, startMs: left.endMs, id: "zoom-" + crypto.randomUUID() },
						]
					: [z],
			);
			if (settings[targetId]) {
				const inherited = settings[targetId];
				draft.sourceAudioTrackSettingsByClip = {
					...settings,
					[left.id]: { ...inherited },
					[right.id]: { ...inherited },
				};
				delete draft.sourceAudioTrackSettingsByClip[targetId];
			}
			return;
		}
		case "merge": {
			const merged = planClipMerge(clips, step.ids, (id) => ({
				...draft.defaultSourceAudioTrackSettings,
				...settings[id],
			}));
			if (!merged) throw new Error("Choose compatible adjacent clips.");
			draft.clipRegions = merged;
			draft.sourceAudioTrackSettingsByClip = { ...settings };
			for (const id of step.ids)
				if (!merged.some((c) => c.id === id))
					delete draft.sourceAudioTrackSettingsByClip[id];
			return;
		}
		case "reorder":
		case "mute":
		case "delete_clip":
		case "trim": {
			const clip = clips.find((c) => c.id === step.id);
			if (!clip) throw new Error("Unknown clip.");
			if (step.op === "mute") {
				draft.clipRegions = clips.map((c) =>
					c === clip ? { ...clip, muted: step.muted } : c,
				);
				return;
			}
			let next;
			if (step.op === "reorder") {
				if (step.index < 0 || step.index >= clips.length)
					throw new Error("Invalid position.");
				next = reorderClipSequence(clips, clip.id, step.index);
			} else if (step.op === "delete_clip") {
				if (clips.length === 1) throw new Error("Keep at least one clip.");
				next = packClipSequence(clips.filter((c) => c !== clip));
				draft.sourceAudioTrackSettingsByClip = { ...settings };
				delete draft.sourceAudioTrackSettingsByClip[clip.id];
			} else {
				if (
					!(
						clip.startMs <= step.startMs &&
						step.startMs < step.endMs &&
						step.endMs <= clip.endMs
					)
				)
					throw new Error("Trim inside the clip.");
				const trimmed = changeClipSpan(clip, step.startMs, step.endMs, 0);
				if (!hasSourceFootage(trimmed)) throw new Error("Trim too short.");
				next = packClipSequence(clips.map((c) => (c === clip ? trimmed : c)));
			}
			draft.clipRegions = next;
			draft.annotationRegions = rippleRegions(draft.annotationRegions, clips, next);
			draft.zoomRegions = rippleRegions(draft.zoomRegions, clips, next);
			draft.audioRegions = rippleRegionAnchors(draft.audioRegions, clips, next);
			return;
		}
		default: {
			if ("mediaPath" in step) throw new Error("Use a dedicated media import.");
			const result = planStep(draft, editing, { ...step, action: "timeline" });
			if ("error" in result) throw new Error(result.error);
		}
	}
}

export async function agentBatch(input: TimelineInput, e: AgentBatchEdit) {
	const { t, addVideo, stillCurrent } = input;
	let index = 0;
	try {
		if (!stillCurrent()) return { error: "Project changed. Inspect again." };
		if (e.op === "retake") {
			const { startMs, endMs } = e;
			checkRange(e, t.clipRegions);
			if (e.mediaPath) {
				const id = await addVideo(e.mediaPath, undefined, stillCurrent, { startMs, endMs });
				return id
					? { applied: e.op, id }
					: { error: "Replacement failed or cancelled. Inspect the project." };
			}
			const original = t.clipRegions.find((c) => c.id === e.clipId);
			if (!original) throw new Error("Unknown replacement clip.");
			const replacement = {
				...original,
				id: "clip-" + crypto.randomUUID(),
				sourceStartMs: getClipSourceStartMs(original),
			};
			const result = planRetake(t, e, replacement, original);
			commitDraft(input, {
				...result,
				defaultSourceAudioTrackSettings: t.defaultSourceAudioTrackSettings,
			});
			return { applied: e.op, id: replacement.id };
		}
		if (e.op !== "apply" || !e.steps.length || e.steps.length > 32)
			throw new Error("Expected 1–32 timeline steps.");
		const draft: Draft = { ...t };
		for (const step of e.steps) {
			index++;
			plan(draft, step, input);
		}
		const summary = {
			steps: index,
			durationMs: Math.max(...draft.clipRegions.map((c) => c.endMs)),
			clips: draft.clipRegions.length,
			zooms: draft.zoomRegions.length,
			overlays: draft.annotationRegions.length,
			audio: draft.audioRegions.length,
		};
		if (!e.dryRun) commitDraft(input, draft);
		return { ...summary, applied: !e.dryRun };
	} catch (error) {
		const message = error instanceof Error ? error.message : "Unable to plan timeline changes.";
		return { error: index ? "Step " + index + ": " + message : message };
	}
}
