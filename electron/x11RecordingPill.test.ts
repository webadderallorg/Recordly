import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachX11RecordingPill, canUseX11RecordingPill } from "./x11RecordingPill";

vi.mock("./trustedRenderer", () => ({
	isTrustedRendererDocument: (url: string) => url === "file:///index.html",
}));

function session() {
	const ipc = new EventEmitter();
	const frame = { url: "file:///index.html" };
	const send = vi.fn();
	let visible = true;
	const hud = Object.assign(new EventEmitter(), {
		webContents: { ipc, mainFrame: frame, send, isDestroyed: () => false },
		isDestroyed: () => false,
		isMinimized: () => false,
		isVisible: () => visible,
		hide: vi.fn(() => {
			visible = false;
		}),
		show: vi.fn(() => {
			visible = true;
			hud.emit("show");
		}),
	});
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		kill: vi.fn(),
		exitCode: null,
		killed: false,
	});
	const start = vi.fn(() => child);
	const close = attachX11RecordingPill(
		hud as unknown as BrowserWindow,
		"/app/pill",
		2,
		start as unknown as Parameters<typeof attachX11RecordingPill>[3],
	);
	const state = (seconds: unknown, paused: unknown = false, senderFrame = frame) =>
		ipc.emit("x11-pill-state", { senderFrame }, seconds, paused);
	const command = (value: string) => child.stdout.write(`${value}\n`);
	return { hud, child, state, command, close, start, send, ipc, frame };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("X11 recording pill", () => {
	it("requires an explicit opt-in and an X server, without changing the session type", () => {
		const env = { DISPLAY: ":0", RECORDLY_X11_RECORDING_PILL: "1" };
		expect(canUseX11RecordingPill("linux", env)).toBe(true);
		expect(canUseX11RecordingPill("linux", { ...env, WAYLAND_DISPLAY: "wayland-0" })).toBe(
			true,
		);
		expect(canUseX11RecordingPill("linux", { ...env, DISPLAY: "" })).toBe(false);
		expect(canUseX11RecordingPill("linux", { DISPLAY: ":0" })).toBe(false);
		expect(canUseX11RecordingPill("darwin", env)).toBe(false);
		expect(canUseX11RecordingPill("win32", env)).toBe(false);
	});

	it("keeps the active HUD until map and round-trips the recorder's own timer and state", () => {
		const { state, command, start, child, send, hud, ipc } = session();
		state(7);
		expect(start).toHaveBeenCalledWith("/app/pill", 2);
		expect(hud.hide).not.toHaveBeenCalled();
		command("stop");
		expect(send).not.toHaveBeenCalled();
		command("ready");
		expect(hud.hide).toHaveBeenCalledOnce();
		command("pause");
		state(8, true);
		command("resume");
		expect(child.stdin.read().toString()).toBe("7 0\n8 1\n");
		expect(start).toHaveBeenCalledOnce();
		command("discard");
		command("stop");
		command("pause");
		expect(send.mock.calls).toEqual([
			["x11-pill-action", "pause"],
			["x11-pill-action", "resume"],
			["stop-recording-from-tray"],
		]);
		expect(child.kill).toHaveBeenCalledOnce();
		expect(hud.show).toHaveBeenCalledOnce();
		expect(ipc.listenerCount("x11-pill-state")).toBe(0);
	});

	it("ignores subframes, untrusted documents and invalid state", () => {
		const { state, start, frame } = session();
		state(2, false, { ...frame });
		frame.url = "https://not-recordly.test/";
		state(2);
		frame.url = "file:///index.html";
		state("3\nstop", true);
		state(3);
		expect(start).not.toHaveBeenCalled();
	});

	it.each([
		"exit",
		"error",
		"stdin",
		"webcam",
		"controls",
		"tray",
		"end",
	])("restores the original owner exactly once after %s", (reason) => {
		const { state, child, command, hud, close, start, send } = session();
		state(0);
		command("ready");
		if (reason === "webcam") state(null);
		else if (reason === "controls") command("controls");
		else if (reason === "tray") hud.show();
		else if (reason === "stdin") child.stdin.emit("error", new Error("EPIPE"));
		else if (reason === "end") close();
		else child.emit(reason);
		state(10);
		command("stop");
		close();
		expect(start).toHaveBeenCalledOnce();
		expect(hud.show).toHaveBeenCalledOnce();
		expect(child.kill).toHaveBeenCalledOnce();
		expect(send).not.toHaveBeenCalled();
	});

	it("does not replace a webcam preview or a manually hidden HUD", () => {
		const webcam = session();
		webcam.state(null);
		expect(webcam.start).not.toHaveBeenCalled();
		const idle = session();
		idle.state(0);
		idle.hud.hide();
		idle.command("ready");
		expect(idle.hud.show).not.toHaveBeenCalled();
		expect(idle.child.kill).toHaveBeenCalledOnce();
	});

	it("does not hide the owner if the helper cannot start", () => {
		const { state, start, hud } = session();
		start.mockImplementationOnce(() => {
			throw new Error("Cannot spawn helper");
		});
		state(0);
		state(1);
		expect(start).toHaveBeenCalledOnce();
		expect(hud.hide).not.toHaveBeenCalled();
	});

	it("falls back permanently for this recording if no map arrives", () => {
		vi.useFakeTimers();
		const { state, command, start, child, hud } = session();
		state(0);
		vi.advanceTimersByTime(3100);
		command("ready");
		state(4);
		expect(start).toHaveBeenCalledOnce();
		expect(hud.hide).not.toHaveBeenCalled();
		expect(child.kill).toHaveBeenCalledOnce();
	});
});
