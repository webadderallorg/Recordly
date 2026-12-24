import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { BrowserWindow, IpcMainEvent } from "electron";
import { isTrustedRendererDocument } from "./trustedRenderer";

export function canUseX11RecordingPill(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
) {
	return (
		platform === "linux" &&
		env.RECORDLY_X11_RECORDING_PILL === "1" &&
		Boolean(env.DISPLAY?.trim())
	);
}

function launch(binary: string, scale: number) {
	return spawn(binary, [String(Math.round(scale))], { stdio: ["pipe", "pipe", "ignore"] });
}

/**
 * Each recording gets at most one helper. Never recreate the BrowserWindow:
 * its renderer owns the recording, and capturing may still be in progress.
 */
export function attachX11RecordingPill(
	hud: BrowserWindow,
	binary: string,
	scale: number,
	start = launch,
): () => void {
	const contents = hud.webContents;
	const ipc = contents.ipc;
	let child: ReturnType<typeof launch> | undefined;
	let timeout: NodeJS.Timeout | undefined;
	let closed = false;
	let hiddenByPill = false;

	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(timeout);
		ipc.removeListener("x11-pill-state", onState);
		hud.removeListener("closed", close);
		hud.removeListener("show", close);
		if (child && child.exitCode === null && !child.killed) child.kill();
		if (hiddenByPill && !hud.isDestroyed() && !hud.isVisible()) hud.show();
	}

	function onCommand(command: string) {
		if (closed || hud.isDestroyed() || contents.isDestroyed()) return;
		if (command === "ready" && !hiddenByPill) {
			clearTimeout(timeout);
			if (!hud.isVisible() || hud.isMinimized()) return close();
			// Only hide after X11 has mapped the replacement. Tray → Show Controls
			// hands control back to the full HUD for the rest of this recording.
			hiddenByPill = true;
			hud.hide();
			hud.once("show", close);
			return;
		}
		if (!hiddenByPill) return;
		if (command === "controls") return close();
		if (command === "stop") {
			contents.send("stop-recording-from-tray");
			close();
		} else if (command === "pause" || command === "resume") {
			contents.send("x11-pill-action", command);
		}
	}

	function onState(event: IpcMainEvent, seconds: unknown, paused: unknown) {
		if (
			closed ||
			!event.senderFrame ||
			event.senderFrame !== contents.mainFrame ||
			!isTrustedRendererDocument(event.senderFrame.url)
		)
			return;
		// null means the webcam, finalization or another full-HUD state is visible.
		if (seconds === null) return close();
		if (
			typeof seconds !== "number" ||
			!Number.isSafeInteger(seconds) ||
			seconds < 0 ||
			seconds >= 600_000 ||
			typeof paused !== "boolean"
		)
			return close();
		if (!child) {
			if (!hud.isVisible() || hud.isMinimized()) return close();
			try {
				child = start(binary, scale);
			} catch {
				return close();
			}
			child.once("error", close);
			child.once("exit", close);
			child.stdin.on("error", close);
			child.stdout.on("error", close);
			createInterface({ input: child.stdout }).on("error", close).on("line", onCommand);
			timeout = setTimeout(close, 3000);
		}
		if (!child.stdin.write(`${seconds} ${paused ? 1 : 0}\n`)) close();
	}

	ipc.on("x11-pill-state", onState);
	hud.once("closed", close);
	return close;
}
