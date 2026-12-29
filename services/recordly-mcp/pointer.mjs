import { open, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { openLocalFile } from "./localFile.mjs";

const time = z.int().min(0).max(86400000);
const axis = z.number().min(0).max(1);
export const targets = z
	.array(
		z.strictObject({
			timeMs: time,
			releaseTimeMs: time.optional(),
			cx: axis,
			cy: axis,
			click: z.boolean().default(false),
			dragTo: z
				.strictObject({
					cx: axis,
					cy: axis,
					durationMs: z.int().min(1).max(60000),
					path: z
						.array(
							z.union([
								z.strictObject({ offsetMs: time, cx: axis, cy: axis }),
								z.strictObject({ offsetMs: time, progress: axis }),
							]),
						)
						.max(4000)
						.optional(),
				})
				.optional(),
		}),
	)
	.min(2)
	.max(500);

// A target is an arrival, not a point to glide past. Spend long gaps resting,
// then accelerate into a shallow arc and settle before pressing the button.
export function pointerTrack(points, ProjectError) {
	const samples = [];
	let previous = points[0];
	function sample(timeMs, cx, cy, interactionType = "move") {
		if (samples.length && timeMs <= samples.at(-1).timeMs)
			throw new ProjectError("Pointer events must be ordered and cannot overlap.");
		samples.push({
			timeMs,
			cx,
			cy,
			interactionType,
			cursorType: "arrow",
			...(interactionType === "move" ? {} : { mouseButton: 1 }),
		});
	}
	if (previous.timeMs > 0) sample(0, previous.cx, previous.cy);
	for (const [i, p] of points.entries()) {
		if (p.click && p.dragTo) throw new ProjectError("Specify either a click or a drag.");
		if (p.releaseTimeMs !== undefined && (!p.click || p.releaseTimeMs <= p.timeMs))
			throw new ProjectError("releaseTimeMs must follow a click press.");
		if (i) {
			const dx = p.cx - previous.cx,
				dy = p.cy - previous.cy,
				d = Math.hypot(dx, dy);
			const gap = p.timeMs - previous.timeMs;
			if (gap <= 0) throw new ProjectError("Pointer targets cannot overlap a press or drag.");
			// Shorten the approach, never move a recorded press to fit an animation.
			const settle = p.click || p.dragTo ? Math.min(65, Math.floor(gap / 4)) : 0;
			const arrival = p.timeMs - settle;
			const duration = Math.min(
				arrival - previous.timeMs - 1,
				Math.round(155 + 178 * Math.log2(1 + 7 * d)),
			);
			const bend = Math.min(0.095, 0.05 / (d || 1)) * (dy > 0 ? -1 : 1);
			for (let ms = 0; ms < duration; ms += 16) {
				const u = 1 - (1 - ms / duration) ** 1.2;
				const s = u ** 3 * (10 - 15 * u + 6 * u * u);
				const offset = 4 * bend * s * (1 - s);
				sample(
					arrival - duration + ms,
					Math.max(0, Math.min(1, previous.cx + dx * s - dy * offset)),
					Math.max(0, Math.min(1, previous.cy + dy * s + dx * offset)),
				);
			}
			if (settle) sample(arrival, p.cx, p.cy);
		}
		if (p.dragTo) {
			const { cx, cy, durationMs } = p.dragTo;
			// Match the editor drag curve. Stay on the axis of a slider and
			// keep the button down until the actual destination is reached.
			sample(p.timeMs, p.cx, p.cy, "click");
			if (p.dragTo.path) {
				for (const point of p.dragTo.path) {
					if (point.offsetMs <= 0 || point.offsetMs >= durationMs)
						throw new ProjectError("Drag samples must be strictly inside the drag.");
					if ("progress" in point)
						sample(
							p.timeMs + point.offsetMs,
							p.cx + (cx - p.cx) * point.progress,
							p.cy + (cy - p.cy) * point.progress,
						);
					else sample(p.timeMs + point.offsetMs, point.cx, point.cy);
				}
			} else
				for (let ms = 16; ms < durationMs; ms += 16) {
					const u = ms / durationMs;
					const progress = u * u * (3 - 2 * u);
					sample(
						p.timeMs + ms,
						p.cx + (cx - p.cx) * progress,
						p.cy + (cy - p.cy) * progress,
					);
				}
			sample(p.timeMs + durationMs, cx, cy, "mouseup");
			previous = { timeMs: p.timeMs + durationMs, cx, cy };
			continue;
		}
		sample(p.timeMs, p.cx, p.cy, p.click ? "click" : "move");
		if (p.click) {
			// Legacy targets carry only a press. Never extend it into the next event.
			const release =
				p.releaseTimeMs ?? Math.min(p.timeMs + 85, (points[i + 1]?.timeMs ?? Infinity) - 1);
			sample(release, p.cx, p.cy, "mouseup");
			previous = { timeMs: release, cx: p.cx, cy: p.cy };
		} else previous = p;
	}
	return samples;
}

export async function saveWithPointer({ project, media, points, save, ProjectError }) {
	const source = project.videoPath;
	if (dirname(source) !== media || !/\.(mp4|mov|m4v|webm)$/i.test(basename(source)))
		throw new ProjectError("Pointer edits require a source in the configured media directory");
	const [clip, ...more] = project.editor.clipRegions ?? [];
	const samples = pointerTrack(points, ProjectError);
	if (
		!clip ||
		more.length ||
		clip.startMs !== 0 ||
		(clip.sourceStartMs ?? 0) !== 0 ||
		(clip.speed ?? 1) !== 1 ||
		!(clip.endMs >= samples.at(-1).timeMs)
	)
		throw new ProjectError(
			"Use a single original-speed clip from zero with all pointer events in bounds",
		);
	// Telemetry belongs to the source filename. Isolate it from every other project.
	const dest = join(media, "pointer-" + crypto.randomUUID() + extname(source));
	const cursor = dest + ".cursor.json";
	const input = await openLocalFile(source);
	const created = [];
	try {
		if (!(await input.stat()).isFile())
			throw new ProjectError("Expected a regular source video");
		const output = await open(dest, "wx", 0o600);
		created.push(dest);
		try {
			await pipeline(input.createReadStream(), output.createWriteStream());
		} finally {
			await output.close();
		}
		await writeFile(cursor, JSON.stringify(samples), { flag: "wx", mode: 0o600 });
		created.push(cursor);
		project.videoPath = dest;
		project.editor.showCursor = true;
		// This path is already eased or measured. A second spring delays the hotspot.
		project.editor.cursorSmoothing = 0;
		return await save(project);
	} catch (error) {
		await Promise.allSettled(created.map((file) => unlink(file)));
		throw error;
	} finally {
		await input.close();
	}
}
