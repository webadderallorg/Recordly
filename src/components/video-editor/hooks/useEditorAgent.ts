import { useLayoutEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { BUILT_IN_WALLPAPERS } from "@/lib/wallpapers";
import type { CheckpointRequest } from "@/shared/editorAgent";
import type { CommitTranscription } from "../captions/useAutoCaptionController";
import type { useEditorExportController } from "../export/useEditorExportController";
import type { useVideoEditorPresets } from "../presets/useVideoEditorPresets";
import type { useEditorProjectController } from "../project/useEditorProjectController";
import { normalizeProjectOverlayRegions } from "../projectOverlayRegionsNormalization";
import type { useAppearanceState } from "../state/useAppearanceState";
import type { useTimelineState } from "../state/useTimelineState";
import { buildInteractionZoomSuggestions } from "../timeline/zoomSuggestionUtils";
import { agentBatch } from "./agentBatch";
import { agentCaptions } from "./agentCaptions";
import { agentEffects } from "./agentEffects";
import { changesProject, projectKey } from "./agentReview";
import { agentTimeline, inspectAgentTimeline } from "./agentTimeline";
import { agentWorkflow } from "./agentWorkflow";
import type { useTimelineEditingController } from "./useTimelineEditingController";

type Finalization = Extract<CheckpointRequest, { attemptId: string }>;

interface Input {
	controller: ReturnType<typeof useEditorProjectController>;
	presets: ReturnType<typeof useVideoEditorPresets>;
	addVideo: (
		path: string,
		index?: number,
		stillCurrent?: () => boolean,
		retake?: { startMs: number; endMs: number },
	) => Promise<string | undefined>;
	importing: boolean;
	playing: boolean;
	open: (path: string) => Promise<boolean | undefined | void>;
	showPanel: (panel: "scene" | "cursor" | "export" | "close_export") => void;
	path: string | null | undefined;
	snapshot: unknown;
	ready: boolean;
	busy: boolean;
	timeline: ReturnType<typeof useTimelineState>;
	editing: ReturnType<typeof useTimelineEditingController>;
	motion: ReturnType<typeof useAppearanceState>;
	agentPreview: ReturnType<typeof useEditorExportController>["agentPreview"];
	agentExport: ReturnType<typeof useEditorExportController>["agentExport"];
	nextLayer: { current: number };
}

export function useEditorAgent({
	playing,
	open,
	showPanel,
	path,
	snapshot,
	ready,
	busy,
	timeline: t,
	editing,
	motion,
	agentExport,
	agentPreview,
	addVideo,
	controller,
	presets,
	importing,
	nextLayer,
}: Input) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: each persisted edit or project switch invalidates the previous token.
	const revision = useMemo(() => crypto.randomUUID(), [path, snapshot]);
	const current = useRef<string | null>(null);
	const baselines = useRef(new Set<string>());
	const pendingFinalizations = useRef(new Map<Finalization, string>());
	// A disconnected socket can release the main-process slot while its edit is
	// still applying. Keep mutation and checkpoint publication in a single turn.
	const editTail = useRef(Promise.resolve());
	useLayoutEffect(() => {
		current.current = ready && !busy ? revision : null;
		return () => {
			current.current = null;
		};
	}, [revision, ready, busy]);
	useLayoutEffect(
		() =>
			window.electronAPI.onAgentRequest?.(async (request, isActive) => {
				if (request.kind === "open") {
					if (busy || importing)
						return { error: "Wait for the editor to finish the current operation." };
					const target = request.root + "/" + request.name;
					if (
						path?.split("\\").join("/") === target.split("\\").join("/") ||
						(await open(target))
					)
						return { opened: request.name };
					return { error: "Could not open project. Check pending changes." };
				}
				if (!path || !t.clipRegions.length)
					return { error: "Open a saved project and wait for the preview." };
				const projectPath = path;
				const normalized = path.split("\\").join("/");
				if (
					normalized.slice(0, normalized.lastIndexOf("/")) !==
					request.root.split("\\").join("/")
				)
					return { error: "Open a saved project in the connected library." };
				if (request.kind === "status" || request.kind === "cancel")
					return agentExport(request);
				const clips = t.clipRegions;
				if (request.kind === "inspect")
					return {
						name: normalized.split("/").pop(),
						reviewId: request.conversationId,
						ready,
						revision,
						busy: busy || importing,
						canUndo: controller.history.canUndo,
						canRedo: controller.history.canRedo,
						...inspectAgentTimeline(t, motion),
						sourceTracks: editing.audio.sourceAudioTrackMeta.map((track) => track.id),
						clips,
						playing,
						padding: motion.padding,
						radius: motion.borderRadius,
						cursorSmoothing: motion.cursorSmoothing,
						cursorClickEffect: motion.cursorClickEffect,
						cursorClickBounce: motion.cursorClickBounce,
						wallpapers: BUILT_IN_WALLPAPERS.map((w) => w.id),
						zooms: t.zoomRegions,
						overlays: t.annotationRegions.map(
							({ id, startMs, endMs, type, position, size, motion }) => ({
								motion,
								position,
								size,
								id,
								startMs,
								endMs,
								type,
							}),
						),
					};
				if (request.revision !== revision)
					return { error: "Project changed. Inspect the live editor again." };
				if (busy || importing) return { error: "Finish the current export first." };
				if (!ready && !(request.kind === "edit" && request.edit.action === "open"))
					return { error: "Wait for the preview." };
				if (request.kind === "preview")
					return agentPreview(request, () => current.current === revision);
				if (request.kind === "export") return agentExport(request);
				const e = request.edit;
				const stillCurrent = () => current.current === revision && isActive();
				const automatic = request.conversationId && changesProject(e);
				const createsCheckpoint =
					e.action === "workflow" && ["save_checkpoint", "begin_review"].includes(e.op);
				const baseline =
					automatic || createsCheckpoint
						? controller.lifecycle.currentProjectSnapshot
						: null;
				if (automatic || createsCheckpoint) {
					if (!baseline) return { error: "Cannot create review checkpoint." };
					if (!baseline.projectId?.trim())
						return {
							error: "Save this legacy project once and inspect again before creating a checkpoint.",
						};
				}
				function enqueue<T>(operation: () => Promise<T>) {
					const result = editTail.current.then(operation);
					editTail.current = result.then(
						() => undefined,
						() => undefined,
					);
					return result;
				}
				// A transcription can finish well after the initial response. Queue only
				// its actual mutation, so status and other edits remain available.
				if (e.action === "captions" && e.op === "transcribe") {
					return runEdit(
						async (apply) => (await enqueue(() => orderedEdit(apply))) === true,
					);
				}
				return enqueue(() => orderedEdit());
				async function finalizeCheckpoint(message: Finalization, activePath?: string) {
					const decision = activePath ? { ...message, currentPath: activePath } : message;
					if ((await window.electronAPI.agentCheckpoint(decision)) === false)
						return false;
					pendingFinalizations.current.delete(message);
					controller.saveActions.autosaveBarriers.current.delete(message.attemptId);
					if (message.op === "accept_attempt")
						baselines.current.add(message.project + message.reviewId);
				}
				async function orderedEdit(apply?: () => boolean) {
					const valid = apply
						? () => current.current === revision
						: e.action === "open"
							? isActive
							: stillCurrent;
					if (!valid())
						return { error: "Project changed or request cancelled. Inspect again." };
					// Retry only the finalization message, never the edit itself.
					for (const [pending, projectId] of pendingFinalizations.current) {
						if (projectId !== controller.lifecycle.currentProjectSnapshot?.projectId)
							continue;
						// The main process binds the attempt to its original sidecar.
						// Retry with that key even after a rename, without replaying the edit.
						try {
							await finalizeCheckpoint(pending, projectPath);
						} catch {
							if (
								pending.reviewId === request.conversationId ||
								(e.action === "workflow" &&
									"reviewId" in e &&
									pending.reviewId === e.reviewId)
							)
								return {
									error: "Could not finalize the prior review checkpoint. Check storage and retry.",
								};
						}
						if (!valid())
							return { error: "Project changed during checkpoint. Inspect again." };
					}
					if (automatic && request.conversationId && baseline?.projectId) {
						const project = projectKey(projectPath, baseline);
						const key = project + request.conversationId;
						if (!baselines.current.has(key)) {
							const attempt = {
								project,
								reviewId: request.conversationId,
								attemptId: crypto.randomUUID(),
							};
							const barriers = controller.saveActions.autosaveBarriers.current;
							const projectId = baseline.projectId;
							const save = async () => {
								await window.electronAPI.agentCheckpoint({
									...attempt,
									op: "save",
									label: "Before agent edits",
									snapshot: baseline,
								});
								barriers.set(attempt.attemptId, { projectId });
							};
							const settle = async (keep: boolean) => {
								const message: Finalization = {
									...attempt,
									op: keep ? "accept_attempt" : "discard_attempt",
								};
								const finalize = () => finalizeCheckpoint(message);
								// Finalization is idempotent for the same attempt. Never replay an edit
								// or report a failed transcription after its captions have been applied.
								try {
									await finalize().catch(() => finalize());
								} catch (error) {
									console.warn("Could not finalize the review checkpoint", error);
									pendingFinalizations.current.set(message, projectId);
									if (keep)
										barriers.set(attempt.attemptId, {
											projectId,
											retry: (activePath) =>
												finalizeCheckpoint(message, activePath),
										});
									else barriers.delete(attempt.attemptId);
								}
							};

							if (apply) {
								await save();
								let committed = false;
								try {
									committed = apply();
									return committed;
								} finally {
									await settle(committed);
								}
							}
							await save();
							let keep = false;
							try {
								if (!stillCurrent())
									return {
										error: "Project changed during checkpoint. Inspect again.",
									};
								try {
									const result = await runEdit();
									keep =
										!!result &&
										typeof result === "object" &&
										!("error" in result);
									return result;
								} finally {
									// An interrupted gesture may already have changed the editor.
									if (current.current !== revision) keep = true;
								}
							} finally {
								await settle(keep);
							}
						}
					}
					return apply ? apply() : runEdit();
				}
				async function runEdit(commitTranscription?: CommitTranscription) {
					if (e.action === "batch")
						return agentBatch(
							{ t, editing, motion, nextLayer, addVideo, stillCurrent },
							e,
						);
					if (e.action === "effects") return agentEffects({ t, editing, nextLayer }, e);
					if (e.action === "workflow")
						return agentWorkflow(controller, presets, projectPath, e, stillCurrent);
					if (e.action === "timeline")
						return agentTimeline(
							{ t, editing, motion, nextLayer, addVideo, stillCurrent },
							e,
						);
					if (e.action === "captions")
						return agentCaptions(
							{
								t,
								autoCaptionController: controller.autoCaption,
								revision,
								current,
								commitTranscription,
							},
							e,
						);
					const commands = editing.clipCommands;
					const end = clips[clips.length - 1].endMs;
					const apply = (fn: () => void) => {
						flushSync(fn);
						return { applied: e.action };
					};
					switch (e.action) {
						case "open": {
							if (
								!e.name.toLowerCase().endsWith(".recordly") ||
								e.name.startsWith(".") ||
								/[\\/]/.test(e.name)
							)
								return { error: "Invalid project name" };
							if (await open(request.root + "/" + e.name)) return { opened: e.name };
							return { error: "Could not open project. Check pending changes." };
						}
						case "panel":
							return apply(() => showPanel(e.panel));
						case "playback": {
							const button =
								document.querySelector<HTMLButtonElement>("[data-playback-toggle]");
							if (!button || button.disabled)
								return { error: "Playback unavailable" };
							if (e.play !== playing) button.click();
							return { requested: e.play };
						}
						case "wallpaper": {
							const item = BUILT_IN_WALLPAPERS.find((w) => w.id === e.id);
							if (!item) return { error: "Unknown built-in wallpaper" };
							return apply(() => motion.setWallpaper(item.publicPath));
						}
						case "drag": {
							const target = e.target;
							const overlay =
								"id" in target
									? t.annotationRegions.find((r) => r.id === target.id)
									: undefined;
							if ("id" in target && !overlay) return { error: "Unknown overlay" };
							if (
								target.kind === "overlay_time" &&
								overlay &&
								target.startMs + overlay.endMs - overlay.startMs > end
							)
								return { error: "Keep the overlay inside the timeline." };
							if (
								target.kind === "overlay" &&
								overlay &&
								(target.x + overlay.size.width > 100 ||
									target.y + overlay.size.height > 100)
							)
								return { error: "Keep the overlay inside the recording." };
							if (
								!Number.isInteger(e.durationMs) ||
								e.durationMs < 150 ||
								e.durationMs > 5000
							)
								return { error: "Invalid drag duration" };
							const started = performance.now();
							const pressUnixMs = Math.round(performance.timeOrigin + started);
							const path: { offsetMs: number; progress: number }[] = [];
							let offsetMs = 0;
							let expected = revision;
							while (true) {
								if (!isActive() || current.current !== expected)
									return {
										error: "Drag interrupted. Inspect the current editor.",
									};
								const elapsed = performance.now() - started;
								const u = Math.min(1, elapsed / e.durationMs);
								const progress = u * u * (3 - 2 * u);
								const mix = (a: number, b: number) =>
									u === 1 ? b : a + (b - a) * progress;
								flushSync(() => {
									if (target.kind === "padding") {
										const v = mix(motion.padding.top, target.percent);
										motion.setPadding({
											linked: true,
											top: v,
											bottom: v,
											left: v,
											right: v,
										});
									} else if (target.kind === "radius")
										motion.setBorderRadius(
											mix(motion.borderRadius, target.percent),
										);
									else if (target.kind === "overlay" && overlay)
										editing.annotationCommands.handleAnnotationPositionChange(
											overlay.id,
											{
												x: mix(overlay.position.x, target.x),
												y: mix(overlay.position.y, target.y),
											},
										);
									else if (target.kind === "overlay_time" && overlay) {
										const start = Math.round(
											mix(overlay.startMs, target.startMs),
										);
										editing.annotationCommands.handleAnnotationSpanChange(
											overlay.id,
											{ start, end: start + overlay.endMs - overlay.startMs },
										);
									}
								});
								// The UI can stall between commits. Preserve the actual trajectory.
								offsetMs =
									Math.round(performance.timeOrigin + performance.now()) -
									pressUnixMs;
								// Preserve a stalled slider until the final frame before it jumps.
								const previous = path[path.length - 1];
								if (offsetMs - (previous?.offsetMs ?? 0) > 34) {
									path.push({
										offsetMs: offsetMs - 16,
										progress: previous?.progress ?? 0,
									});
								}
								if (u === 1) break;
								if (offsetMs > 0) path.push({ offsetMs, progress });
								if (!current.current) return { error: "Editor unavailable" };
								expected = current.current;
								await new Promise((resolve) => setTimeout(resolve, 16));
							}
							return {
								applied: e.action,
								pressUnixMs,
								releaseUnixMs: pressUnixMs + offsetMs,
								durationMs: offsetMs,
								path,
							};
						}
						case "padding":
							return apply(() =>
								motion.setPadding({
									linked: true,
									top: e.percent,
									bottom: e.percent,
									left: e.percent,
									right: e.percent,
								}),
							);
						case "radius":
							return apply(() => motion.setBorderRadius(e.percent));
						case "cursor":
							return apply(() => {
								if (e.style) motion.setCursorStyle(e.style);
								if (e.effect) motion.setCursorClickEffect(e.effect);
							});

						case "split":
							if (
								!Number.isInteger(e.atMs) ||
								!flushSync(() => commands.handleClipSplit(e.atMs))
							)
								return {
									error: "Split inside a clip and leave source footage on both sides.",
								};
							return { applied: e.action };
						case "mute":
						case "delete_clip":
						case "trim": {
							const clip = clips.find((c) => c.id === e.id);
							if (!clip) return { error: "Unknown clip" };
							if (e.action === "mute")
								return apply(() =>
									t.setClipRegions(
										clips.map((c) =>
											c === clip ? { ...clip, muted: e.muted } : c,
										),
									),
								);
							if (e.action === "delete_clip") {
								if (clips.length === 1) return { error: "Keep at least one clip." };
								return apply(() => commands.handleClipDelete(e.id));
							}
							if (
								!(
									clip.startMs <= e.startMs &&
									e.startMs < e.endMs &&
									e.endMs <= clip.endMs
								)
							)
								return { error: "Trim must be inside the clip." };
							if (
								!flushSync(() =>
									commands.handleClipSpanChange(e.id, {
										start: e.startMs,
										end: e.endMs,
									}),
								)
							)
								return { error: "Trim must retain source footage." };
							return { applied: e.action };
						}
						case "auto_zoom": {
							const result = buildInteractionZoomSuggestions({
								clipRegions: clips,
								totalMs: end,
								cursorTelemetry: editing.cursor.normalizedCursorTelemetry,
								motion,
							});
							if (!result.suggestions.length)
								return { error: "No zooms available. " + result.status };
							return apply(() => {
								t.setZoomRegions([]);
								t.setSelectedZoomId(null);
								for (const { start, end, focus } of result.suggestions)
									editing.zoomCommands.handleZoomSuggested({ start, end }, focus);
								const depth = e.depth;
								if (depth)
									t.setZoomRegions((regions) =>
										regions.map((r) => ({ ...r, depth })),
									);
							});
						}
						case "add_overlays": {
							const added = normalizeProjectOverlayRegions({
								annotationRegions: e.regions,
							}).normalizedAnnotationRegions;
							if (
								!added.length ||
								added.some(
									(r) => r.startMs < 0 || r.startMs >= r.endMs || r.endMs > end,
								)
							)
								return { error: "Invalid overlay" };
							const layer = t.annotationRegions.reduce(
								(max, r) => Math.max(max, r.zIndex, (r.trackIndex ?? 0) + 1),
								0,
							);
							return apply(() => {
								t.setAnnotationRegions([
									...t.annotationRegions,
									...added.map((r, i) => ({
										...r,
										trackIndex: layer + i,
										zIndex: layer + i + 1,
									})),
								]);
								nextLayer.current = Math.max(
									nextLayer.current,
									layer + added.length + 1,
								);
							});
						}
						case "remove_overlay":
							if (!t.annotationRegions.some((r) => r.id === e.id))
								return { error: "Unknown overlay" };
							return apply(() => {
								t.setSelectedAnnotationId(null);
								t.setAnnotationRegions(
									t.annotationRegions.filter((r) => r.id !== e.id),
								);
							});
						default:
							return { error: "Unknown action" };
					}
				}
			}),
		[
			path,
			revision,
			busy,
			ready,
			editing,
			motion,
			agentExport,
			agentPreview,
			addVideo,
			controller,
			presets,
			importing,
			t,
			nextLayer,
			playing,
			open,
			showPanel,
		],
	);
}
