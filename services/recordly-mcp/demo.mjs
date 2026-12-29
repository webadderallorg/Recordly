import { join } from "node:path";
import { z } from "zod";

const axis = z.number().min(0).max(1);
const target = z.union([z.string().trim().min(1).max(250), z.strictObject({ cx: axis, cy: axis })]);
const step = z.discriminatedUnion("action", [
	z.strictObject({ action: z.literal("click"), target }),
	z.strictObject({ action: z.literal("hover"), target }),
	z.strictObject({
		action: z.literal("drag"),
		target,
		to: target,
		durationMs: z.int().min(150).max(5000).default(900),
	}),
	z.strictObject({
		action: z.literal("type"),
		target,
		text: z
			.string()
			.min(1)
			.max(160)
			.refine((value) => !/\p{Cc}/u.test(value), "Demo text contains a control character"),
	}),
	z.strictObject({
		action: z.literal("select"),
		target: z.string().trim().min(1).max(250),
		value: z.string().max(160),
	}),
	z.strictObject({ action: z.literal("wait"), durationMs: z.int().min(50).max(15000) }),
	// Enter can submit forms. Keep scripted key presses limited to navigation and dismissal.
	z.strictObject({ action: z.literal("press"), key: z.enum(["Tab", "Escape"]) }),
	z.strictObject({ action: z.literal("scroll"), deltaY: z.int().min(-3000).max(3000) }),
	z.strictObject({
		action: z.literal("navigate"),
		path: z
			.string()
			.min(1)
			.max(2048)
			.regex(/^\/(?![\\/])/),
	}),
]);
export function registerDemo({ tool, send, title, media, create, ProjectError }) {
	tool(
		"record_demo",
		"Record a silent 1280×720 walkthrough in a fresh hidden browser. Use a user-approved public HTTPS URL, or recordly:demo for an offline sample (#options, #sort, #search, #slider). Use CSS selectors or normalized {cx,cy}. Click custom dropdowns twice (trigger then item). select changes a native select by value. Use scroll with signed deltaY pixels, or press with Tab or Escape. Same-origin navigation only. No sign-in, credentials, form submission, purchases or other consequential actions. Inputs are visible. Each action and actual press is timed from the recording clock. After opening the result use native edit_timeline auto_zoom without offset or click effects. Limit 3 minutes.",
		{
			title,
			url: z.union([
				z.literal("recordly:demo"),
				z
					.url({ protocol: /^https$/ })
					.max(2048)
					.refine((v) => {
						const u = new URL(v);
						return !u.username && !u.password && !u.port;
					}),
			]),
			steps: z.array(step).min(1).max(75),
		},
		async ({ title, ...script }) => {
			const { file, durationMs, actions } = await send({ kind: "demo", script });
			if (
				!/^demo-[0-9a-f-]{36}\.mp4$/.test(file) ||
				!Number.isSafeInteger(durationMs) ||
				durationMs < 1
			)
				throw new ProjectError("Invalid demo result");
			try {
				const project = await create(join(media, file), durationMs, title, undefined, {
					timedPointer: true,
				});
				return { ...project, file, durationMs, actions };
			} catch {
				throw new ProjectError(
					`Recording saved. Use import_video with file ${file}, durationMs ${durationMs} and an unused title. Then use save_edited_copy with changes {"cursorSmoothing":0} to preserve the timed pointer.`,
				);
			}
		},
		false,
	);
}
