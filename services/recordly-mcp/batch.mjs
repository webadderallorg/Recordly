import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { addOverlays, overlays } from "./media.mjs";
import { timelineOperations, video } from "./timeline.mjs";

const id = z.string().min(1).max(160);
const ms = z.int().min(0).max(86400000);
const span = { startMs: ms, endMs: ms };
// Only synchronous operations captured in editor history can participate.
const allowed = new Set([
	"speed",
	"merge",
	"duplicate",
	"reorder",
	"clip_volume",
	"arrow",
	"redact",
	"blur",
	"add_zoom",
	"edit_zoom",
	"delete_zoom",
	"edit_audio",
	"delete_audio",
]);
const step = z.discriminatedUnion("op", [
	...Object.values(timelineOperations)
		.flat()
		.filter((o) => allowed.has(o.shape.op.value)),
	z.strictObject({ op: z.literal("split"), atMs: ms }),
	z.strictObject({ op: z.literal("trim"), id, ...span }),
	z.strictObject({ op: z.literal("mute"), id, muted: z.boolean() }),
	z.strictObject({ op: z.literal("delete_clip"), id }),
	z.strictObject({ op: z.literal("auto_zoom"), depth: z.int().min(1).max(6).optional() }),
	z.strictObject({ op: z.literal("remove_overlay"), id }),
	z.strictObject({ op: z.literal("add_overlays"), items: overlays }),
]);

export function registerBatch({ tool, send, revision, media, ProjectError }) {
	tool(
		"batch_edit",
		"Validate and apply up to 32 timeline steps in order as one undoable change. A failed step leaves the timeline untouched. Use dryRun to preview. Times are milliseconds on the result of preceding steps. Use auto_zoom after cuts for native interaction timing. Never anticipate clicks or add a second delay. Get fresh editor state after success.",
		{ revision, steps: z.array(step).min(1).max(32), dryRun: z.boolean().default(false) },
		async ({ revision, steps, dryRun }) => {
			const prepared = [];
			let bytes = 0;
			for (const edit of steps) {
				if (
					(edit.op === "edit_audio" || edit.op === "edit_zoom") &&
					Object.keys(edit).length <= 2
				)
					throw new ProjectError("Specify a setting to change.");
				if (edit.op !== "add_overlays") {
					prepared.push(edit);
					continue;
				}
				// Resolve assets before sending. Only the renderer knows the intermediate
				// post-cut duration, so it validates each item's exact timeline bounds.
				const editor = { clipRegions: [{ endMs: 86400000 }] };
				await addOverlays(editor, edit.items, media, ProjectError);
				bytes += Buffer.byteLength(JSON.stringify(editor.annotationRegions));
				if (bytes > 20 * 1024 * 1024) throw new ProjectError("Use smaller image overlays.");
				prepared.push({ op: edit.op, regions: editor.annotationRegions });
			}
			return send({
				kind: "edit",
				revision,
				edit: { action: "batch", op: "apply", steps: prepared, dryRun },
			});
		},
		false,
		true,
	);
	tool(
		"replace_interval",
		"Replace [startMs,endMs) in the open timeline with one entire take from list_media or a copy of an existing clip. Earlier and later footage stays intact. Downstream items shift by the duration difference. Effects inside the removed section are cut. Review masks and captions on the replacement. Undo restores the prior edit.",
		{
			revision,
			...span,
			source: z.union([z.strictObject({ file: video }), z.strictObject({ clipId: id })]),
		},
		async ({ revision, startMs, endMs, source }) => {
			if (startMs >= endMs) throw new ProjectError("Choose a nonempty interval.");
			const edit = { action: "batch", op: "retake", startMs, endMs };
			if (source.file) {
				if (!media) throw new ProjectError("Configure a media directory first.");
				const path = join(await realpath(media), source.file);
				const stat = await lstat(path);
				if (!stat.isFile() || !stat.size)
					throw new ProjectError("Select a regular, nonempty video.");
				edit.mediaPath = path;
			} else edit.clipId = source.clipId;
			return send({ kind: "edit", revision, edit });
		},
		false,
		true,
	);
}
