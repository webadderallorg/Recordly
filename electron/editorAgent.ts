import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import path from "node:path";
import { app, type BrowserWindow, ipcMain, type WebContents } from "electron";
import { closedCaptureStatus, prepareAgentCapture, registerCaptureReceipts } from "./agentCapture";
import { projectCheckpointMedia } from "./agentCheckpointMedia";
import { createProjectCheckpoints } from "./agentCheckpointScope";
import { agentConnections } from "./agentConnections";
import { recordDemo } from "./agentDemo";
import { checkAgentProject } from "./agentProjectAccess";
import { trashAgentProject } from "./agentTrash";
import { getProjectsDir } from "./ipc/project/manager";
import { currentProjectContextVersion, currentProjectPath } from "./ipc/state";
import { approveUserPath } from "./ipc/utils";
import { isTrustedRenderer, isTrustedRendererDocument } from "./trustedRenderer";
import { getHudOverlayWindow } from "./windows";

export function registerEditorAgent(
	findEditor: () => BrowserWindow | null,
	createEditor: (background: boolean) => BrowserWindow | null,
	closeBackground: (editor: BrowserWindow) => boolean,
) {
	registerCaptureReceipts();
	const dir = path.join(app.getPath("userData"), "mcp");
	let pending: { id: string; sender: WebContents; socket: Socket } | undefined;
	const connections = agentConnections(dir, () => listen());
	const { socketPath, media } = connections;
	const mounted = new WeakSet<WebContents>();
	const watched = new WeakSet<WebContents>();
	const hidden = new WeakMap<BrowserWindow, string>();
	ipcMain.on("agent-ready", (event) => {
		const sender = event.sender;
		if (!isTrustedRenderer(event) || sender !== findEditor()?.webContents) return;
		if (!watched.has(sender)) {
			watched.add(sender);
			const invalidate = () => {
				mounted.delete(sender);
				if (pending?.sender === sender) pending.socket.destroy();
			};
			sender.on("did-start-navigation", (details) => {
				if (details.isMainFrame && !details.isSameDocument) invalidate();
			});
			sender.on("render-process-gone", invalidate);
		}
		mounted.add(sender);
	});
	const server = createServer((socket) => {
		socket.on("error", () => socket.destroy());
		socket.setTimeout(10000, () => socket.destroy());
		socket.on("close", () => {
			if (pending?.socket === socket) {
				const { sender, id } = pending;
				pending = undefined;
				if (!sender.isDestroyed()) sender.send("agent-request-cancelled", id);
			}
		});
		socket.setEncoding("utf8");
		let data = "";
		socket.on("data", async (part) => {
			data += part;
			if (data.length > 24 * 1024 * 1024) return socket.destroy();
			if (!data.includes("\n")) return;
			socket.pause();
			const fail = (error: string) => socket.end(JSON.stringify({ error }));
			try {
				const request = JSON.parse(data);
				const token = request.token;
				const scope = connections.scopeFor(token);
				delete request.token;
				const e = request.edit;
				const readOnly =
					request.kind === "inspect" ||
					request.kind === "preview" ||
					request.kind === "doctor" ||
					(request.kind === "edit" &&
						((e?.action === "workflow" &&
							["list_checkpoints", "list_presets", "review_changes"].includes(
								e.op,
							)) ||
							(e?.action === "captions" && ["read", "suggest_cuts"].includes(e.op))));
				if (
					!scope ||
					(scope === "capture" && !["capture", "doctor"].includes(request.kind)) ||
					(request.kind === "capture" && !["full", "capture"].includes(scope)) ||
					(["demo", "trash"].includes(request.kind) && scope !== "full") ||
					(scope === "read" && !readOnly) ||
					(scope !== "full" &&
						e?.action === "workflow" &&
						["share_status", "request_share"].includes(e.op))
				)
					return fail("Access denied");
				const library = await getProjectsDir();
				if (
					![
						"inspect",
						"edit",
						"export",
						"status",
						"cancel",
						"open",
						"close_background",
						"trash",
						"doctor",
						"demo",
						"capture",
						"preview",
					].includes(request.kind) ||
					request.root !== (await realpath(library))
				)
					return fail("Wrong Recordly library");
				request.root = library;
				if (request.kind === "trash") {
					if (pending) return fail("Editor busy");
					try {
						return socket.end(
							JSON.stringify(
								await trashAgentProject(
									library,
									request,
									() =>
										connections.scopeFor(token) === "full" && !socket.destroyed,
								),
							),
						);
					} catch (error) {
						return fail(
							error instanceof Error
								? error.message
								: "Could not move the project to Trash.",
						);
					}
				}
				if (request.kind === "doctor")
					return socket.end(
						JSON.stringify({
							connected: true,
							version: app.getVersion(),
							scope,
							packaged: app.isPackaged,
							editorOpen: Boolean(findEditor()),
							editorVisible: Boolean(findEditor()?.isVisible()),
							recorderAvailable: Boolean(getHudOverlayWindow()),
						}),
					);
				if (request.kind === "demo") {
					socket.setTimeout(360000);
					const stop = new AbortController();
					socket.once("close", () => stop.abort());
					try {
						return socket.end(
							JSON.stringify(await recordDemo(request.script, media, stop.signal)),
						);
					} catch (error) {
						return fail(error instanceof Error ? error.message : "Demo failed");
					}
				}
				if (request.kind === "preview") socket.setTimeout(29000);
				if (
					request.kind === "edit" &&
					(e?.action === "timeline" || (e?.action === "batch" && e.op === "retake")) &&
					e.mediaPath
				) {
					const file = e.mediaPath;
					const stat = await lstat(file);
					if (
						!stat.isFile() ||
						stat.nlink !== 1 ||
						path.dirname(await realpath(file)) !== (await realpath(media)) ||
						!/[.](mp4|mov|webm|mp3|m4a|wav)$/i.test(file)
					)
						return fail("Invalid media file");
					approveUserPath(file);
					if (e.op === "insert_video" || e.op === "retake") socket.setTimeout(900000);
				}
				const capture = request.kind === "capture";
				let editor = capture ? getHudOverlayWindow() : findEditor();
				if (capture) {
					if (!editor && request.op === "status")
						return socket.end(JSON.stringify(closedCaptureStatus(request.recordingId)));
					if (!editor || (request.op === "start" && !editor.isVisible()))
						return fail("Open the recording toolbar first");
					if (
						!["list", "start", "status", "pause", "resume", "stop"].includes(request.op)
					)
						return fail("Unknown recording operation");
					socket.setTimeout(27000);
				}
				if (request.kind === "close_background") {
					if (
						!editor ||
						editor.isVisible() ||
						hidden.get(editor) !== token ||
						connections.scopeFor(token) !== scope
					)
						return fail("No hidden editor for this client");
					if (pending || !closeBackground(editor))
						return fail("Wait for saving and exports to finish.");
					return socket.end(JSON.stringify({ closed: true }));
				}
				const activePath = currentProjectPath;
				if (
					!(await checkAgentProject(library, request, activePath)) ||
					activePath !== currentProjectPath
				)
					return fail("Open a regular project in the connected library.");
				if (request.kind === "open") {
					if (connections.scopeFor(token) !== scope) return fail("Access revoked");
					editor = findEditor();
					let provisional = false;
					if (editor?.isVisible() && request.background)
						return fail("Close the visible editor before starting a hidden session.");
					if (!editor) {
						editor = createEditor(request.background === true);
						if (editor && request.background) {
							provisional = true;
							hidden.set(editor, token);
							const created = editor;
							created.once("show", () => hidden.delete(created));
						}
					} else if (
						(request.background || hidden.has(editor)) &&
						hidden.get(editor) !== token
					)
						return fail("Another client owns the hidden editor.");
					if (!editor) return fail("Finish recording or onboarding first");
					socket.setTimeout(27000);
					const target = editor.webContents;
					const deadline = Date.now() + 15000;
					while (
						!mounted.has(target) &&
						!target.isDestroyed() &&
						!socket.destroyed &&
						Date.now() < deadline
					)
						await new Promise((resolve) => setTimeout(resolve, 50));
					// A new renderer can take several seconds to mount. Validate the
					// entry again after that wait, before handing it to the editor.
					const validTarget = await checkAgentProject(
						library,
						request,
						currentProjectPath,
					).catch(() => false);
					if (!validTarget || !mounted.has(target) || editor !== findEditor()) {
						if (
							provisional &&
							editor === findEditor() &&
							hidden.get(editor) === token &&
							!editor.isDestroyed() &&
							!editor.isVisible()
						)
							closeBackground(editor);
						return fail(validTarget ? "Editor did not load" : "Project file changed");
					}
					if (!request.background && !editor.isVisible()) editor.showInactive();
				}
				if (editor && hidden.has(editor) && hidden.get(editor) !== token)
					return fail("Another client owns the hidden editor.");
				if (connections.scopeFor(token) !== scope) return fail("Access revoked");
				const sender = editor?.webContents;
				if (!sender || !isTrustedRendererDocument(sender.getURL()))
					return fail("Open a Recordly project first");
				if (!capture && !mounted.has(sender)) return fail("Editor did not load");
				if (e?.action === "workflow" && e.op === "request_share" && !editor?.isVisible())
					return fail("Show the editor before requesting share approval.");
				if (pending || !server.listening || socket.destroyed)
					return fail("Editor unavailable or busy");
				const id = randomUUID();
				if (request.kind === "export") {
					if (!["mp4", "gif", "wav", "m4a"].includes(request.format))
						return fail("Unknown export format");
					socket.setTimeout(900000);
					request.outputPath = path.join(
						app.getPath("downloads"),
						"Recordly-" + id + "." + request.format,
					);
				}
				pending = { id, sender, socket };
				if (capture) {
					const active = () => pending?.id === id && !socket.destroyed;
					try {
						await prepareAgentCapture(request, active);
					} catch (error) {
						if (active()) {
							pending = undefined;
							return fail(
								error instanceof Error ? error.message : "Capture unavailable",
							);
						}
						return;
					}
					if (!active()) return;
				}
				sender.send("agent-request", id, request);
			} catch {
				fail("Invalid editor request");
			}
		});
	});
	ipcMain.handle("agent-response", (event, id, result) => {
		if (
			!pending ||
			pending.id !== id ||
			event.sender !== pending.sender ||
			!isTrustedRenderer(event)
		)
			return;
		pending.socket.end(JSON.stringify(result));
		pending = undefined;
	});
	const listen = async () => {
		if (server.listening) return;
		await mkdir(dir, { recursive: true, mode: 0o700 });
		if (!(await lstat(dir)).isDirectory()) throw Error("Invalid agent directory");
		await chmod(dir, 0o700);
		if (process.platform !== "win32") await rm(socketPath, { force: true });
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(socketPath, () => {
				server.off("error", reject);
				resolve();
			});
		});
	};
	const ready = connections
		.init()
		.catch(() => console.error("[agent] Failed to load local connections"));
	ipcMain.handle("agent-settings", async (event, action) => {
		if (!isTrustedRenderer(event)) throw Error("Invalid renderer");
		await ready;
		const result = await connections.settings(action);
		const editor = findEditor();
		const owner = editor && hidden.get(editor);
		if (editor && owner && !connections.scopeFor(owner)) {
			// Return the window to the user, preserving any unsaved edits.
			hidden.delete(editor);
			editor.showInactive();
		}
		return result;
	});
	const projectCheckpoint = createProjectCheckpoints(dir);
	ipcMain.handle("agent-checkpoint", (event, request) => {
		if (!isTrustedRenderer(event) || event.sender !== findEditor()?.webContents)
			throw Error("Invalid renderer");
		const version = currentProjectContextVersion;
		return projectCheckpoint(
			request,
			projectCheckpointMedia(
				() =>
					version === currentProjectContextVersion &&
					!!currentProjectPath &&
					path.resolve(currentProjectPath) ===
						path.resolve(JSON.parse(request.project)[0]),
			),
		);
	});
	app.once("quit", () => {
		if (server.listening) server.close();
	});
}
