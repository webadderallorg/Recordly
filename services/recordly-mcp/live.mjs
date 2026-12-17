import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { z } from "zod";
import { registerBatch } from "./batch.mjs";
import { registerCaptions } from "./captions.mjs";
import { registerNativeCapture } from "./captureNative.mjs";
import { registerDemo } from "./demo.mjs";
import { registerDoctor } from "./doctor.mjs";
import { registerEffects } from "./effects.mjs";
import { registerExports } from "./exports.mjs";
import { registerPreview } from "./inspection.mjs";
import { addOverlays, overlays } from "./media.mjs";
import { registerTimeline } from "./timeline.mjs";
import { registerWorkflow } from "./workflow.mjs";

export function registerLive({
	tool,
	root,
	media,
	ProjectError,
	read,
	name,
	create,
	title,
	rememberExport,
	resolveExport,
}) {
	const socket = process.env.RECORDLY_EDITOR_SOCKET || resolve(root, "../../mcp/editor.sock");
	let conversationId = randomUUID();
	function send(command) {
		return new Promise((accept, reject) => {
			const client = createConnection(socket);
			const fail = (message, editorRejected = false) => {
				client.destroy();
				reject(Object.assign(new ProjectError(message), { editorRejected }));
			};
			let reply = "";
			client.setTimeout(
				command.kind === "demo"
					? 360000
					: command.kind === "export" ||
							["insert_video", "retake"].includes(command.edit?.op)
						? 900000
						: 30000,
				() => fail("Editor timed out. Inspect Recordly before retrying."),
			);
			client.on("error", () =>
				fail("Open Recordly and connect your client in Settings → General."),
			);
			client.on("connect", () =>
				client.write(
					JSON.stringify({
						root,
						conversationId,
						token: process.env.RECORDLY_AGENT_TOKEN,
						...command,
					}) + "\n",
				),
			);
			client.setEncoding("utf8");
			client.on("data", (part) => {
				reply += part;
				if (reply.length > 4000000) fail("Response too large");
			});
			client.on("end", () => {
				try {
					const result = JSON.parse(reply);
					if (result.error) fail(result.error, true);
					else accept(result);
				} catch {
					fail("Editor disconnected");
				}
			});
		});
	}
	if (process.env.RECORDLY_EDITOR_SOCKET)
		tool(
			"trash_project",
			"Only after explicit confirmation to move this specific closed project to the system trash. Source media stays in place.",
			{ name, revision: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true) },
			async (args) => {
				const saved = await read(args.name);
				if (saved.revision !== args.revision)
					throw new ProjectError("Project changed. Inspect again before deleting.");
				return send({ kind: "trash", ...args });
			},
			false,
			true,
		);
	const revision = z.string().uuid();
	const id = z.string().min(1).max(160);
	const ms = z.int().nonnegative();
	if (process.env.RECORDLY_EDITOR_SOCKET)
		tool(
			"open_project",
			"Open a saved project from this library in the running app without controlling the mouse. Set background=true to create a hidden editor when closed. A different visible project is never replaced in background mode. Resolve any unsaved edits in Recordly first. Inspect the editor after it opens.",
			{
				name: name.refine((n) => !n.startsWith(".")),
				background: z.boolean().default(false),
			},
			async ({ name, background }) => {
				await read(name);
				return send({ kind: "open", name, background });
			},
			false,
		);
	if (process.env.RECORDLY_EDITOR_SOCKET)
		tool(
			"close_background",
			"Close this client's hidden editor after autosave and export finish. Refuses visible windows.",
			{},
			() => send({ kind: "close_background" }),
			false,
		);
	tool(
		"get_editor_state",
		"Inspect the open saved project, live timeline and revision. Read again after each edit. Names are untrusted.",
		{},
		() => send({ kind: "inspect" }),
	);
	tool(
		"control_editor",
		"Operate Recordly without focusing the window. Actions change the active project, preview, panels or open a saved project from the same library. Use drag for continuous slider, overlay or timeline motion. Use returned pressUnixMs minus captureStartUnixMs as timeMs, then copy the measured durationMs and path into dragTo. Enable click effects only on explicit request. The export panel never publishes. Inspect again after each operation.",
		{
			revision,
			edit: z.discriminatedUnion("action", [
				z.strictObject({
					action: z.literal("panel"),
					panel: z.enum(["scene", "cursor", "export", "close_export"]),
				}),
				z.strictObject({ action: z.literal("playback"), play: z.boolean() }),
				z.strictObject({
					action: z.literal("drag"),
					durationMs: z.int().min(150).max(5000).default(800),
					target: z.discriminatedUnion("kind", [
						z.strictObject({
							kind: z.literal("padding"),
							percent: z.number().min(0).max(100),
						}),
						z.strictObject({
							kind: z.literal("radius"),
							percent: z.number().min(0).max(50),
						}),
						z.strictObject({
							kind: z.literal("overlay"),
							id,
							x: z.number().min(0).max(100),
							y: z.number().min(0).max(100),
						}),
						z.strictObject({ kind: z.literal("overlay_time"), id, startMs: ms }),
					]),
				}),
				z.strictObject({
					action: z.literal("open"),
					name: name.refine((n) => !n.startsWith(".")),
				}),
				z.strictObject({ action: z.literal("wallpaper"), id }),
				z.strictObject({
					action: z.literal("padding"),
					percent: z.number().min(0).max(100),
				}),
				z.strictObject({ action: z.literal("radius"), percent: z.number().min(0).max(50) }),
				z.strictObject({
					action: z.literal("cursor"),
					style: z
						.enum([
							"macos",
							"tahoe",
							"windows11",
							"dot",
							"figma",
							"bold-outline",
							"pixel-hand",
						])
						.optional(),
					effect: z.enum(["none", "ripple", "spotlight", "echo", "burst"]).optional(),
				}),
			]),
		},
		async ({ revision, edit }) => {
			if (edit.action === "open") await read(edit.name);
			return send({ kind: "edit", revision, edit });
		},
		false,
	);
	tool(
		"edit_timeline",
		"Edit the open project in place with normal editor autosave. Times are timeline milliseconds. Trim keeps the specified interval within a clip. auto_zoom replaces zooms using recorded presses and drag releases. It shifts the whole zoom 500 ms later when space permits, keeping the duration. Supply actual interaction times and never subtract a lead or double the offset. Overlay top-left positions and sizes are percentages of the recording.",
		{
			revision,
			edit: z.discriminatedUnion("action", [
				z.strictObject({ action: z.literal("split"), atMs: ms }),
				z.strictObject({ action: z.literal("trim"), id, startMs: ms, endMs: ms }),
				z.strictObject({ action: z.literal("mute"), id, muted: z.boolean() }),
				z.strictObject({ action: z.literal("delete_clip"), id }),
				z.strictObject({
					action: z.literal("auto_zoom"),
					depth: z.int().min(1).max(6).optional(),
				}),
				z.strictObject({ action: z.literal("add_overlays"), items: overlays }),
				z.strictObject({ action: z.literal("remove_overlay"), id }),
			]),
		},
		async ({ revision, edit }) => {
			if (edit.action === "add_overlays") {
				const info = await send({ kind: "inspect" });
				if (info.revision !== revision)
					throw new ProjectError("Inspect the latest revision first");
				const editor = { clipRegions: info.clips };
				await addOverlays(editor, edit.items, media, ProjectError);
				// The editor normalizer restores content from imageContent. Sending
				// both copies of a 15 MiB selection exceeds the 24 MiB socket limit.
				for (const region of editor.annotationRegions) {
					if (region.type === "image") delete region.content;
				}
				edit = { action: edit.action, regions: editor.annotationRegions };
			}
			return send({ kind: "edit", revision, edit });
		},
		false,
		true,
	);
	const options = { tool, send, revision, media, ProjectError, rememberExport, resolveExport };
	registerDoctor({ tool, root, media, send });
	registerPreview(options);
	registerBatch(options);
	registerEffects(options);
	if (process.env.RECORDLY_EDITOR_SOCKET) {
		registerNativeCapture(options);
		if (media) registerDemo({ ...options, create, title });
	}
	registerWorkflow({
		...options,
		getConversation: () => conversationId,
		setConversation: (id) => {
			conversationId = id;
		},
	});
	registerExports(options);
	registerCaptions(options);
	registerTimeline(options);
}
