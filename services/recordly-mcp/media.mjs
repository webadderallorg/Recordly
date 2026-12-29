import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { openLocalFile } from "./localFile.mjs";

const fileName = z
	.string()
	.refine((value) => /^(?!\.)[^/\\:\p{Cc}]+$/u.test(value), "Expected a plain filename");
const percent = z.number().min(0).max(100);
const color = z.string().regex(/^#[a-f\d]{6}$/i);
const area = {
	startMs: z.int().nonnegative(),
	endMs: z.int().positive(),
	x: percent,
	y: percent,
	width: percent.min(1),
	height: percent.min(1),
};
const image = fileName.regex(/\.(png|jpe?g)$/i);
const video = fileName.regex(/\.(mp4|mov|webm|m4v)$/i);
export const overlays = z
	.array(
		z.discriminatedUnion("type", [
			z.strictObject({
				...area,
				type: z.literal("text"),
				text: z.string().trim().min(1).max(1500),
				fontSize: z.number().min(8).max(180).default(44),
				color: color.default("#ffffff"),
				background: color.optional(),
			}),
			z.strictObject({ ...area, type: z.literal("image"), file: image }),
		]),
	)
	.min(1)
	.max(24);
async function asset(folder, name, limit) {
	const f = await openLocalFile(join(folder, name));
	try {
		const stat = await f.stat();
		if (!stat.isFile() || !stat.size || stat.size > limit) throw Error("Invalid file");
		if (limit !== Infinity) return await f.readFile();
	} finally {
		await f.close();
	}
}
export async function addOverlays(editor, items, media, ProjectError) {
	const end = editor.clipRegions?.at(-1)?.endMs;
	editor.annotationRegions ??= [];
	const regions = editor.annotationRegions;
	let layer = regions.reduce((m, r) => Math.max(m, r.zIndex || 0, r.trackIndex || 0), 0);
	let total = 0;
	for (const item of items) {
		const { startMs, endMs, x, y, width, height, type } = item;
		if (!(startMs < endMs && endMs <= end))
			throw new ProjectError("Overlay must fit within a known timeline");
		const region = {
			id: "annotation-" + crypto.randomUUID(),
			startMs,
			endMs,
			type,
			position: { x, y },
			size: { width, height },
			trackIndex: layer,
			zIndex: ++layer,
		};
		if (type === "text") {
			region.textContent = region.content = item.text;
			region.style = {
				fontSize: item.fontSize,
				color: item.color,
				backgroundColor: item.background ?? "transparent",
			};
		} else {
			if (!media) throw new ProjectError("Configure a media directory first");
			const bytes = await asset(media, item.file, 5 * 1024 * 1024);
			total += bytes.length;
			if (total > 15 * 1024 * 1024) throw new ProjectError("Combined images exceed 15 MiB");
			const format =
				bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
					? "png"
					: bytes.subarray(0, 3).toString("hex") === "ffd8ff"
						? "jpeg"
						: null;
			if (!format) throw new ProjectError("Expected PNG or JPEG");
			region.imageContent = region.content =
				"data:image/" + format + ";base64," + bytes.toString("base64");
		}
		regions.push(region);
	}
}
export function registerMedia({ tool, media, title, create }) {
	tool(
		"list_media",
		"List user-provided images, audio and videos in the configured media directory.",
		{},
		async () =>
			(await readdir(media, { withFileTypes: true }))
				.filter(
					(f) =>
						f.isFile() &&
						(image.safeParse(f.name).success ||
							video.safeParse(f.name).success ||
							/\.(m4a|mp3|wav)$/i.test(f.name)),
				)
				.map((f) => f.name),
	);
	tool(
		"import_video",
		"Create a project referencing a local source video. Supply its measured duration in milliseconds.",
		{ title, file: video, durationMs: z.int().positive() },
		async ({ title, file, durationMs }) => {
			await asset(media, file, Infinity);
			return create(join(media, file), durationMs, title);
		},
		false,
	);
}
