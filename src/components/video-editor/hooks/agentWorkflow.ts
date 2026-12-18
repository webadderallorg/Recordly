import { flushSync } from "react-dom";
import type { WorkflowEdit } from "@/shared/editorAgent";
import type { useVideoEditorPresets } from "../presets/useVideoEditorPresets";
import type { useEditorProjectController } from "../project/useEditorProjectController";
import { projectKey, reviewChanges } from "./agentReview";

export async function agentWorkflow(
	controller: ReturnType<typeof useEditorProjectController>,
	presets: ReturnType<typeof useVideoEditorPresets>,
	path: string,
	edit: WorkflowEdit,
	current: () => boolean,
) {
	const { history, lifecycle } = controller;
	const snapshot = lifecycle.currentProjectSnapshot;
	if (!snapshot) return { error: "Missing project snapshot" };
	const project = projectKey(path, snapshot);
	const save = (label: string) =>
		window.electronAPI.agentCheckpoint({ op: "save", project, label, snapshot });
	switch (edit.op) {
		case "save_checkpoint":
			return save(edit.label);
		case "list_checkpoints":
			return window.electronAPI.agentCheckpoint({ op: "list", project });
		case "begin_review":
			return window.electronAPI.agentCheckpoint({
				op: "save",
				project,
				label: edit.label,
				snapshot,
				reviewId: edit.reviewId,
			});
		case "review_changes":
		case "accept_changes":
		case "reject_changes":
		case "rewind_conversation":
		case "restore_checkpoint": {
			const resetTranscription = controller.autoCaption.captureTranscriptionReset();
			const id = edit.op === "restore_checkpoint" ? edit.checkpointId : edit.reviewId;
			const data = await window.electronAPI
				.agentCheckpoint({
					op: "restore",
					project,
					id,
				})
				.catch(() => null);
			if (!data)
				return { error: "No matching baseline for this project. Check list_checkpoints." };
			if (!current()) return { error: "Project changed before restore" };
			if (edit.op === "review_changes")
				return { reviewId: id, ...reviewChanges(data as typeof snapshot, snapshot) };
			if (edit.op === "accept_changes")
				return { accepted: id, version: await save("Accepted changes") };
			const backup = await save("Before restore");
			if (
				!current() ||
				!(await lifecycle.applyLoadedProject(
					data,
					path,
					{ isCurrent: current },
					true,
					resetTranscription,
				))
			)
				return { error: "Restore failed. Check project and source files." };

			return { restored: id, backup };
		}
		case "undo_edit":
		case "redo_edit": {
			const undo = edit.op === "undo_edit";
			if (undo ? !history.canUndo : !history.canRedo)
				return { error: "No timeline change available" };
			flushSync(undo ? history.handleUndo : history.handleRedo);
			return { applied: edit.op };
		}
		case "list_presets":
			return presets.editorPresets.map(({ id, name }) => ({ id, name }));
		case "apply_preset": {
			if (edit.id !== "default" && !presets.editorPresets.some((p) => p.id === edit.id))
				return { error: "Unknown preset" };
			flushSync(() =>
				edit.id === "default"
					? presets.handleApplyDefaultPreset()
					: presets.handleApplyEditorPreset(edit.id),
			);
			return { applied: edit.id };
		}
		case "request_share":
		case "share_status": {
			const detail: ShareEvent = { path, open: edit.op === "request_share" };
			window.dispatchEvent(new CustomEvent("recordly-agent-share", { detail }));
			return detail.result ?? { error: "Open the editor before sharing." };
		}
		default:
			return { error: "Unknown workflow" };
	}
}
export type ShareEvent = { path: string; open: boolean; result?: { state: string; url?: string } };
