import { randomUUID } from "node:crypto";
import { z } from "zod";
export function registerWorkflow({ tool, send, revision, getConversation, setConversation }) {
	tool(
		"begin_review",
		"Start a named group of edits. Save its reviewId across tool sessions. Changes are live and autosave. For a draft, open a project copy first.",
		{ revision, label: z.string().trim().min(1).max(80) },
		async ({ revision, label }) => {
			const reviewId = randomUUID();
			await send({
				kind: "edit",
				revision,
				edit: { action: "workflow", op: "begin_review", label, reviewId },
			});
			setConversation(reviewId);
			return { reviewId };
		},
		false,
	);
	for (const [op, description] of Object.entries({
		review_changes:
			"Compare current settings and track counts to the baseline. Use preview_frames for a visual review.",
		accept_changes: "Checkpoint the current version and begin a new group on the next edit.",
		reject_changes:
			"Restore the whole baseline including intervening manual edits. Save the current version first. Ask before discarding user changes.",
		rewind_conversation:
			"Undo all project changes since the first edit on this connection or a saved reviewId, including intervening manual edits. Preserve a recovery checkpoint.",
	})) {
		tool(
			op,
			description +
				" Defaults to this connection. Use list_checkpoints for previous review IDs.",
			{ revision, reviewId: z.string().uuid().optional() },
			async ({ revision, reviewId = getConversation() }) => {
				const result = await send({
					kind: "edit",
					revision,
					edit: { action: "workflow", op, reviewId },
				});
				if (op !== "review_changes") setConversation(randomUUID());
				return result;
			},
			op === "review_changes",
			op === "reject_changes" || op === "rewind_conversation",
		);
	}
	const workflow = (key, description, shape = {}, readOnly = false) =>
		tool(
			key,
			description,
			{ revision, ...shape },
			({ revision, ...data }) =>
				send({ kind: "edit", revision, edit: { action: "workflow", op: key, ...data } }),
			readOnly,
			key === "restore_checkpoint",
		);
	workflow(
		"save_checkpoint",
		"Save the current live edit and undo history locally before a series of changes. Media is referenced.",
		{ label: z.string().trim().min(1).max(80) },
	);
	workflow("list_checkpoints", "List recovery points for this project.", {}, true);
	workflow(
		"restore_checkpoint",
		"Restore a local checkpoint in the same project. Automatically save the current version first.",
		{ checkpointId: z.string().uuid() },
	);
	workflow("undo_edit", "Undo the latest timeline edit. Inspect first.");
	workflow("redo_edit", "Redo the latest undone timeline edit.");
	workflow("list_presets", "List saved styles in the editor.", {}, true);
	workflow("apply_preset", "Apply a saved style. Use default to reset.", {
		id: z.string().min(1).max(160),
	});
	workflow(
		"request_share",
		"Open the cloud publishing screen for explicit approval in Recordly. Never uploads automatically.",
	);
	workflow(
		"share_status",
		"Check for an approved share link for this revision. Do not distribute it without permission.",
		{},
		true,
	);
}
