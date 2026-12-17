import { randomUUID } from "node:crypto";
import { lstat, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ffmpeg } from "./inspection.mjs";

const id = z.string().min(1).max(160);
const ms = z.int().min(0).max(86400000);
const span = { startMs: ms, endMs: ms };
const fraction = z.number().min(0).max(1);
const percent = z.number().min(0).max(100);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const area = { ...span, x: percent, y: percent, width: percent.min(1), height: percent.min(1) };
const zoom = {
	...span,
	depth: z.int().min(1).max(6),
	focus: z.strictObject({ cx: fraction, cy: fraction }),
	mode: z.enum(["auto", "manual"]).default("manual"),
};
const filename = z
	.string()
	.max(255)
	.refine(
		(value) => /^(?!\.)[^/\\:\p{Cc}]+$/u.test(value),
		"Use a plain filename from list_media.",
	);
export const video = filename.regex(/\.(mp4|mov|webm)$/i);
const audio = filename.regex(/\.(mp3|wav|m4a)$/i);
const audioSettings = {
	...span,
	volume: fraction.default(1),
	normalize: z.boolean().default(false),
	sourceStartMs: ms.default(0),
};

// Fades are rendered into a separate WAV. The editor and export can use the same
// immutable source, including after undo, save and reopen.
async function fade(path, stat, edit, ProjectError) {
	const { startMs, endMs, fadeInMs, fadeOutMs, sourceStartMs } = edit;
	const duration = endMs - startMs;
	if (duration > 1800000 || fadeInMs + fadeOutMs > duration)
		throw new ProjectError("Use a region of up to 30 minutes with non-overlapping fades.");
	const filters = [];
	if (fadeInMs) filters.push("afade=t=in:st=0:d=" + fadeInMs / 1000);
	if (fadeOutMs)
		filters.push("afade=t=out:st=" + (duration - fadeOutMs) / 1000 + ":d=" + fadeOutMs / 1000);
	const output = join(dirname(path), "fade-" + randomUUID() + ".wav");
	try {
		await ffmpeg(
			{ path, stat },
			[
				"-n",
				"-map",
				"0:a:0",
				"-vn",
				"-t",
				String(duration / 1000),
				"-af",
				filters.join(","),
				"-ar",
				"48000",
				"-ac",
				"2",
				"-c:a",
				"pcm_s16le",
				output,
			],
			ProjectError,
			{ seekMs: sourceStartMs },
		);
		if ((await lstat(output)).size < duration * 192)
			throw new ProjectError("The audio is shorter than the requested fade region.");
		return output;
	} catch (error) {
		await rm(output, { force: true });
		throw error;
	}
}

export const timelineOperations = {
	edit_clips: [
		z.strictObject({ op: z.literal("reorder"), id, index: z.int().nonnegative() }),
		z.strictObject({ op: z.literal("duplicate"), id }),
		z.strictObject({ op: z.literal("merge"), ids: z.array(id).min(2).max(500) }),
		z.strictObject({ op: z.literal("speed"), id, speed: z.number().min(0.25).max(16) }),
		z.strictObject({
			op: z.literal("insert_video"),
			file: video,
			index: z.int().nonnegative().optional(),
		}),
	],
	edit_zoom: [
		z.strictObject({ op: z.literal("add_zoom"), ...zoom }),
		z.strictObject({
			op: z.literal("edit_zoom"),
			id,
			startMs: ms.optional(),
			endMs: ms.optional(),
			depth: zoom.depth.optional(),
			focus: zoom.focus.optional(),
			mode: z.enum(["auto", "manual"]).optional(),
		}),
		z.strictObject({ op: z.literal("delete_zoom"), id }),
	],
	edit_visuals: [
		z.strictObject({
			op: z.literal("arrow"),
			...area,
			direction: z.enum([
				"left",
				"right",
				"up",
				"down",
				"up-left",
				"up-right",
				"down-left",
				"down-right",
			]),
			color: color.default("#ff4433"),
			strokeWidth: z.number().min(1).max(30).default(5),
		}),
		z.strictObject({
			op: z.literal("blur"),
			...area,
			strength: z.int().min(1).max(100).default(20),
		}),
		z.strictObject({ op: z.literal("redact"), ...area, color: color.default("#000000") }),
		z.strictObject({
			op: z.literal("crop"),
			x: fraction,
			y: fraction,
			width: fraction.min(0.01),
			height: fraction.min(0.01),
		}),
		z.strictObject({
			op: z.literal("webcam"),
			enabled: z.boolean(),
			file: video.optional(),
			position: z.strictObject({ x: fraction, y: fraction }).optional(),
			shape: z.enum(["circle", "squircle", "rectangle"]).optional(),
			size: percent.min(10).optional(),
			mirror: z.boolean().optional(),
			loop: z.boolean().optional(),
		}),
	],
	edit_audio: [
		z.strictObject({
			op: z.literal("add_audio"),
			file: audio,
			...audioSettings,
			fadeInMs: ms.default(0),
			fadeOutMs: ms.default(0),
		}),
		z.strictObject({
			op: z.literal("edit_audio"),
			id,
			startMs: ms.optional(),
			endMs: ms.optional(),
			sourceStartMs: ms.optional(),
			volume: fraction.optional(),
			normalize: z.boolean().optional(),
		}),
		z.strictObject({ op: z.literal("delete_audio"), id }),
		z.strictObject({
			op: z.literal("clip_volume"),
			id,
			track: z.enum(["mixed", "system", "mic"]),
			volume: fraction,
			normalize: z.boolean().default(false),
		}),
	],
};

export function registerTimeline({ tool, send, media, ProjectError, revision }) {
	function register(name, description, ops) {
		tool(
			name,
			description + " Use get_editor_state again after each edit.",
			{ revision, edit: z.discriminatedUnion("op", ops) },
			async ({ revision, edit }) => {
				const { file, fadeInMs, fadeOutMs, ...params } = edit;
				if (edit.op === "edit_audio" || edit.op === "edit_zoom") {
					if (Object.keys(edit).length <= 2)
						throw new ProjectError("Supply a property to update.");
				}
				let generatedFade;
				if (file) {
					if (!media) throw new ProjectError("Configure a media directory first.");
					const folder = await realpath(media);
					const path = join(folder, file);
					const stat = await lstat(path);
					if (!stat.isFile() || !stat.size)
						throw new ProjectError("Select a regular, nonempty media file.");
					params.mediaPath = path;
					if (fadeInMs || fadeOutMs) {
						const state = await send({ kind: "inspect" });
						if (
							state.revision !== revision ||
							!state.ready ||
							state.busy ||
							edit.endMs > Math.max(...state.clips.map((c) => c.endMs))
						)
							throw new ProjectError(
								"Inspect the current timeline before applying fades.",
							);
						generatedFade = await fade(path, stat, edit, ProjectError);
						params.mediaPath = generatedFade;
						params.sourceStartMs = 0;
					}
				}
				try {
					return await send({
						kind: "edit",
						revision,
						edit: { action: "timeline", ...params },
					});
				} catch (error) {
					// On transport loss the editor may already reference this file.
					if (generatedFade && error.editorRejected)
						await rm(generatedFade, { force: true }).catch(() =>
							console.warn("Could not remove unused fade audio"),
						);
					throw error;
				}
			},
			false,
			true,
		);
	}
	register(
		"edit_clips",
		"Edit the primary sequence by clip ID. Indices are zero-based final positions. Duplicate inserts immediately after the original including its zooms and annotations. Insert a video from list_media (MP4, MOV, WebM) at index or append. Speed is a multiplier.",
		timelineOperations.edit_clips,
	);
	register(
		"edit_zoom",
		"Add, update or delete one zoom. Use timeline milliseconds and normalized viewport focus. For interaction-driven zooms prefer Recordly auto_zoom so click timing and the delayed zoom-out are preserved. Do not move the start earlier or enable click effects.",
		timelineOperations.edit_zoom,
	);
	register(
		"edit_visuals",
		"Add timed arrows, blur or solid redaction with top-left bounds in percent and timeline milliseconds. Review redactions before sharing. Crop uses fractions. Webcam uses normalized position, percent size and optional video from list_media. Hide with enabled=false.",
		timelineOperations.edit_visuals,
	);
	register(
		"edit_audio",
		"Import user-provided WAV, MP3 or M4A from list_media, update region settings, delete a region or mix a source track. Times in ms. Volume 0–1. Optional import fades create a separate WAV in the media folder (up to 30 minutes, requires FFmpeg).",
		timelineOperations.edit_audio,
	);
}
