import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";

let child: Dialog;
class Dialog extends EventEmitter {
	webContents = Object.assign(new EventEmitter(), {
		mainFrame: {},
		ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }),
	});
	private destroyed = false;
	constructor() {
		super();
		child = this;
	}
	loadURL = () => new Promise<void>(() => {});
	show = () => this.emit("show");
	close = () => this.destroy();
	isDestroyed = () => this.destroyed;
	destroy() {
		this.destroyed = true;
		this.emit("closed");
	}
}

vi.mock("electron", () => ({ BrowserWindow: Dialog }));
const { showMicrophoneNameDialog } = await import("./microphoneNameDialog");

function open() {
	const parent = {
		getChildWindows: () => [],
		webContents: { getURL: () => "http://127.0.0.1/?windowType=hud-overlay" },
	} as unknown as BrowserWindow;
	const restore = vi.fn();
	const result = showMicrophoneNameDialog(parent, "preload.js", "USB Mic", "", restore);
	return { result, restore };
}

it("restores HUD input when the dialog appears and closes after saving", async () => {
	const { result, restore } = open();
	child.emit("ready-to-show");
	expect(restore).toHaveBeenCalledOnce();
	child.webContents.ipc.emit(
		"microphone-name:save",
		{ senderFrame: child.webContents.mainFrame },
		" Desk ",
	);
	await expect(result).resolves.toBe("Desk");
	expect(restore).toHaveBeenCalledTimes(2);
});

it("cancels a crashed modal even if navigation has not settled", async () => {
	const { result, restore } = open();
	child.webContents.emit("render-process-gone");
	expect(child.isDestroyed()).toBe(true);
	await expect(result).resolves.toBeNull();
	expect(restore).toHaveBeenCalledOnce();
});
