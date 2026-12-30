import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import {
	commands,
	navigationKeys,
	type RecordedCommand,
} from "../../../src/shared/recordingShortcuts";
import { getHudOverlayInteractiveBounds, getHudOverlayWindow } from "../../windows";
import { getPrebundledNativeHelperPath } from "../paths/binaries";
import { hasX11Display, isLikelyLinuxWaylandSession } from "../register/sourceMapping";
import { recordingPreferencesStore } from "../settings/recordingPreferencesStore";
import {
	hasLoggedInteractionHookFailure,
	interactionCaptureCleanup,
	isCursorCaptureActive,
	lastLeftClick,
	portalMonitorActive,
	setHasLoggedInteractionHookFailure,
	setInteractionCaptureCleanup,
	setLastLeftClick,
	setLinuxCursorScreenPoint,
} from "../state";
import type {
	CursorInteractionType,
	HookEventListener,
	HookMouseEvent,
	UiohookLike,
	UiohookModuleNamespace,
} from "../types";
import {
	isLinuxWaylandPointerCaptureAvailable,
	startLinuxWaylandPointerCapture,
} from "./linuxWaylandPointer";
import {
	captureShortcut,
	getCursorCaptureElapsedMs,
	getCursorScreenPoint,
	getHookCursorScreenPoint,
	getNormalizedCursorPoint,
	isCurrentWaylandEvent,
	isCursorCapturePaused,
	isWaylandPressInCapture,
	pushCursorSample,
	releaseWaylandButton,
} from "./telemetry";
import { createTypingActivityListener } from "./typingCapture";

const nodeRequire = createRequire(import.meta.url);

export function normalizeHookMouseButton(rawButton: unknown): 1 | 2 | 3 {
	if (typeof rawButton !== "number" || !Number.isFinite(rawButton)) {
		return 1;
	}

	if (rawButton === 2 || rawButton === 39) {
		return 2;
	}

	if (rawButton === 3 || rawButton === 38) {
		return 3;
	}

	return 1;
}

export function getHookMouseButton(event: HookMouseEvent | null | undefined): 1 | 2 | 3 {
	return normalizeHookMouseButton(
		event?.button ?? event?.mouseButton ?? event?.data?.button ?? event?.data?.mouseButton,
	);
}

export function stopInteractionCapture() {
	if (interactionCaptureCleanup) {
		interactionCaptureCleanup();
		setInteractionCaptureCleanup(null);
	}
}

function isUiohookLike(value: unknown): value is UiohookLike {
	const candidate = value as Partial<UiohookLike> | null;
	return typeof candidate?.on === "function" && typeof candidate?.start === "function";
}

function resolveUiohookModule(moduleExports: UiohookModuleNamespace) {
	const defaultExport = moduleExports.default;

	if (moduleExports.uIOhook) {
		return moduleExports.uIOhook;
	}

	if (moduleExports.uiohook) {
		return moduleExports.uiohook;
	}

	if (moduleExports.Uiohook) {
		return moduleExports.Uiohook;
	}

	if (isUiohookLike(defaultExport)) {
		return defaultExport;
	}

	if (defaultExport?.uIOhook) {
		return defaultExport.uIOhook;
	}

	if (defaultExport?.uiohook) {
		return defaultExport.uiohook;
	}

	if (defaultExport?.Uiohook) {
		return defaultExport.Uiohook;
	}

	return null;
}

function shouldRepairBundledUiohookBinary(error: unknown): error is NodeJS.ErrnoException {
	if (process.platform !== "darwin") {
		return false;
	}

	if (process.arch !== "arm64") {
		return false;
	}

	const candidate = error as NodeJS.ErrnoException | null;
	return (
		candidate?.code === "ERR_DLOPEN_FAILED" &&
		typeof candidate.message === "string" &&
		candidate.message.includes("incompatible architecture")
	);
}

export function repairBundledUiohookBinaryForCurrentArch(
	error: unknown,
	options?: {
		packageRoot?: string;
		platform?: NodeJS.Platform;
		arch?: string;
		log?: (message: string) => void;
	},
) {
	const platform = options?.platform ?? process.platform;
	const arch = options?.arch ?? process.arch;

	if (platform !== "darwin" || arch !== "arm64") {
		return false;
	}

	const candidate = error as NodeJS.ErrnoException | null;
	if (
		candidate?.code !== "ERR_DLOPEN_FAILED" ||
		typeof candidate.message !== "string" ||
		!candidate.message.includes("incompatible architecture")
	) {
		return false;
	}

	const packageRoot =
		options?.packageRoot ?? path.dirname(nodeRequire.resolve("uiohook-napi/package.json"));
	const prebuildPath = path.join(packageRoot, "prebuilds", `darwin-${arch}`, "node.napi.node");
	const buildPath = path.join(packageRoot, "build", "Release", "uiohook_napi.node");

	if (!fs.existsSync(prebuildPath)) {
		return false;
	}

	try {
		fs.mkdirSync(path.dirname(buildPath), { recursive: true });
		fs.copyFileSync(prebuildPath, buildPath);
		(options?.log ?? console.warn)(
			"[CursorTelemetry] Repaired stale uiohook-napi binary using bundled darwin-arm64 prebuild.",
		);
		return true;
	} catch {
		return false;
	}
}

function loadUiohookModule() {
	try {
		const moduleExports = nodeRequire("uiohook-napi") as UiohookModuleNamespace;
		return resolveUiohookModule(moduleExports);
	} catch (error) {
		if (!shouldRepairBundledUiohookBinary(error)) {
			throw error;
		}

		if (!repairBundledUiohookBinaryForCurrentArch(error)) {
			throw error;
		}

		delete nodeRequire.cache[nodeRequire.resolve("uiohook-napi")];
		const moduleExports = nodeRequire("uiohook-napi") as UiohookModuleNamespace;
		return resolveUiohookModule(moduleExports);
	}
}

export function shouldStartGlobalInteractionHook(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
) {
	if (platform === "linux") {
		return hasX11Display(env);
	}

	// On macOS, uiohook can block forever while its native event tap starts
	// (notably when Accessibility permission is unavailable or stale). Because
	// start() executes synchronously, that freezes Electron's main thread and
	// makes every window, including the recording HUD, unresponsive. Cursor
	// position and visual-state telemetry still come from the existing native
	// macOS monitor and Electron sampler.
	return platform !== "darwin";
}

function overInteractiveHud() {
	const hudBounds = getHudOverlayInteractiveBounds();
	const hud = getHudOverlayWindow();
	if (hud?.isVisible() && !hud.isMinimized() && hudBounds) {
		const cursor = getCursorScreenPoint();
		const isInsideHudInteractiveElement = hudBounds.some(
			(bounds) =>
				cursor.x >= bounds.left &&
				cursor.x <= bounds.right &&
				cursor.y >= bounds.top &&
				cursor.y <= bounds.bottom,
		);
		if (isInsideHudInteractiveElement) {
			return true;
		}
	}

	return false;
}

export function recordCursorMouseDown(button: 1 | 2 | 3, eventMs?: number) {
	if (!isCursorCaptureActive || isCursorCapturePaused()) {
		return;
	}

	if (overInteractiveHud()) return;
	const point = getNormalizedCursorPoint();
	if (!point) {
		return;
	}

	const timeMs = getCursorCaptureElapsedMs(eventMs);
	let interactionType: CursorInteractionType = "click";

	if (button === 2) {
		interactionType = "right-click";
	} else if (button === 3) {
		interactionType = "middle-click";
	} else {
		const thresholdMs = 350;
		const distance = lastLeftClick
			? Math.hypot(point.cx - lastLeftClick.cx, point.cy - lastLeftClick.cy)
			: Number.POSITIVE_INFINITY;

		if (
			lastLeftClick &&
			timeMs >= lastLeftClick.timeMs &&
			timeMs - lastLeftClick.timeMs <= thresholdMs &&
			distance <= 0.04
		) {
			interactionType = "double-click";
		}

		if (!lastLeftClick || timeMs >= lastLeftClick.timeMs)
			setLastLeftClick({ timeMs, cx: point.cx, cy: point.cy });
	}

	pushCursorSample(point.cx, point.cy, timeMs, interactionType, undefined, button);
	return true;
}

export function recordCursorMouseUp(button?: 1 | 2 | 3, eventMs?: number) {
	if (!isCursorCaptureActive || isCursorCapturePaused()) {
		return;
	}

	const point = getNormalizedCursorPoint();
	if (!point) {
		return;
	}

	pushCursorSample(
		point.cx,
		point.cy,
		getCursorCaptureElapsedMs(eventMs),
		"mouseup",
		undefined,
		button,
	);
}

function watchX11Layout(apply: (layout: string | null) => void) {
	const helper = getPrebundledNativeHelperPath("recordly-x11-shortcut-layout");
	const child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore"] });
	const lines = createInterface({ input: child.stdout });
	lines.on("line", apply);
	let stopped = false;
	child.once("error", (error) => console.warn("X11 shortcut layout unavailable:", error));
	child.once("close", () => {
		if (!stopped) apply(null);
	});
	return () => {
		stopped = true;
		lines.close();
		child.stdin.end();
	};
}

// uiohook reports the physical key, not the XKB lock state. Never infer
// the state from press parity (recording can start with Caps Lock on).
function readX11CapsLock(onState: (enabled: boolean) => void) {
	const owner = interactionCaptureCleanup;
	execFile("/usr/bin/xset", ["q"], { timeout: 500, encoding: "utf8" }, (error, stdout) => {
		if (error || !owner || owner !== interactionCaptureCleanup) return;
		const state = /Caps Lock:\s+(on|off)\b/i.exec(stdout)?.[1].toLowerCase();
		if (state) onState(state === "on");
	});
}

// Resolve only the supported editing commands. Exclude Ctrl+Alt, which can
// represent AltGr text entry on international keyboards.
export function createCommandListener(keys: Record<string, number>, watchLayout = false) {
	const plain = new Map<number, RecordedCommand>();
	const shifted = new Map<number, RecordedCommand>();
	const standalone = new Map<number, RecordedCommand>();
	for (const key of navigationKeys) {
		const code = keys?.[key];
		if (typeof code === "number") standalone.set(code, key);
	}
	if (typeof keys?.NumpadEnter === "number") standalone.set(keys.NumpadEnter, "Enter");
	function mapCommands(letters: Record<string, number>) {
		plain.clear();
		shifted.clear();
		for (const name of Object.keys(commands) as (keyof typeof commands)[]) {
			const chord = commands[name];
			const code = letters?.[chord.slice(-1)];
			if (typeof code === "number")
				(chord.startsWith("Shift+") ? shifted : plain).set(code, name);
		}
	}
	// Windows uiohook converts virtual keys to its named codes. X11 reports
	// physical positions, so replace the US mapping with the server keymap.
	if (!watchLayout) mapCommands(keys);
	function applyX11Layout(layout: string | null) {
		// Older development builds may not have the Linux helper yet.
		if (layout === null) return mapCommands(keys);
		if (!/^[a-z-]{96}$/.test(layout)) return;
		const letters: Record<string, number> = {};
		for (let i = 0; i < layout.length; i++) {
			if (layout[i] !== "-") letters[layout[i].toUpperCase()] = i + 1;
		}
		mapCommands(Object.keys(letters).length ? letters : keys);
	}
	let capsQuery = 0;
	let lastCapsState: boolean | undefined;
	const held = new Set<number>();
	const keyup: HookEventListener = ({ keycode }) => {
		if (keycode) held.delete(keycode);
	};
	const keydown: HookEventListener = (event) => {
		if (!event.keycode || !isCursorCaptureActive || held.has(event.keycode)) return;
		if (process.platform === "linux" && event.keycode === keys?.CapsLock) {
			held.add(event.keycode);
			const query = ++capsQuery;
			if (isCursorCapturePaused()) {
				lastCapsState = undefined;
				return;
			}
			readX11CapsLock((enabled) => {
				if (query !== capsQuery || lastCapsState === enabled) return;
				lastCapsState = enabled;
				captureShortcut(enabled ? "CapsLockOn" : "CapsLockOff", "Ctrl");
			});
			return;
		}
		if (event.altKey || event.metaKey || isCursorCapturePaused()) return;
		if (!event.ctrlKey && event.shiftKey) return;
		const modified = event.shiftKey ? shifted : plain;
		const command = (event.ctrlKey ? modified : standalone).get(event.keycode);
		if (command) {
			held.add(event.keycode);
			captureShortcut(command, "Ctrl");
		}
	};
	return { keydown, keyup, applyX11Layout };
}

export async function startInteractionCapture(shortcuts = false) {
	if (!isCursorCaptureActive) {
		return;
	}

	if (!["darwin", "win32", "linux"].includes(process.platform)) {
		return;
	}

	if (process.platform === "linux" && isLikelyLinuxWaylandSession(process.env)) {
		if (portalMonitorActive && isLinuxWaylandPointerCaptureAvailable()) {
			stopInteractionCapture();
			setInteractionCaptureCleanup(
				startLinuxWaylandPointerCapture({
					isCurrentPress: isCurrentWaylandEvent,
					canJoinPress: () => isWaylandPressInCapture() && !overInteractiveHud(),
					onUnavailable: () => setLinuxCursorScreenPoint(null),
					onPoint: (point) => {
						if (!isCursorCaptureActive || isCursorCapturePaused()) return;
						setLinuxCursorScreenPoint({
							...point,
							space: "dip",
							updatedAt: Date.now(),
						});
					},
					onButton: (button, pressed, eventMs, downMs) => {
						if (!isCurrentWaylandEvent(downMs)) return false;
						if (pressed)
							return (
								isWaylandPressInCapture() &&
								recordCursorMouseDown(button, eventMs) === true
							);
						releaseWaylandButton(button, eventMs);
						return true;
					},
				}),
			);
			return;
		}
	}

	if (!shouldStartGlobalInteractionHook()) {
		console.warn(
			process.platform === "linux"
				? "[CursorTelemetry] No pointer source for this session: needs X11 or Hyprland."
				: "[CursorTelemetry] Skipping the blocking global interaction hook on macOS.",
		);
		return;
	}

	stopInteractionCapture();

	try {
		const hook = loadUiohookModule();
		console.log(
			"[CursorTelemetry] hook loaded:",
			!!hook,
			"has.on:",
			typeof hook?.on,
			"has.start:",
			typeof hook?.start,
		);
		if (!isCursorCaptureActive) {
			return;
		}

		if (!hook || typeof hook.on !== "function" || typeof hook.start !== "function") {
			console.log("[CursorTelemetry] hook unusable — aborting interaction capture");
			return;
		}

		const onMouseDown = (event: HookMouseEvent) => {
			recordCursorMouseDown(getHookMouseButton(event));
		};

		const onMouseUp = (event: HookMouseEvent) => {
			recordCursorMouseUp(getHookMouseButton(event));
		};

		const onMouseMove = (event: HookMouseEvent) => {
			if (process.platform !== "linux" || !isCursorCaptureActive || isCursorCapturePaused()) {
				return;
			}

			const point = getHookCursorScreenPoint(event);
			if (!point) {
				return;
			}

			setLinuxCursorScreenPoint({
				x: point.x,
				y: point.y,
				space: "x11-root",
				updatedAt: Date.now(),
			});
		};

		const onCommand = shortcuts
			? createCommandListener(
					nodeRequire("uiohook-napi").UiohookKey,
					process.platform === "linux",
				)
			: undefined;
		if (onCommand) {
			hook.on("keydown", onCommand.keydown);
			hook.on("keyup", onCommand.keyup);
		}
		const onTypingActivity = createTypingActivityListener();
		let closed = false;
		// Attach only after explicit consent. A delayed preference read cannot
		// subscribe after this recording has been stopped or replaced.
		void recordingPreferencesStore
			.read()
			.then((prefs) => {
				if (!closed && prefs.typingActivityEnabled === true)
					hook.on("keydown", onTypingActivity);
			})
			.catch(() => console.warn("Typing activity is unavailable."));
		hook.on("mousedown", onMouseDown);
		hook.on("mouseup", onMouseUp);
		if (process.platform === "linux") {
			hook.on("mousemove", onMouseMove);
		}

		let stopLayout: (() => void) | undefined;
		setInteractionCaptureCleanup(() => {
			closed = true;
			stopLayout?.();
			try {
				if (typeof hook.off === "function") {
					if (onCommand) {
						hook.off("keydown", onCommand.keydown);
						hook.off("keyup", onCommand.keyup);
					}
					hook.off("mousedown", onMouseDown);
					hook.off("mouseup", onMouseUp);
					hook.off("keydown", onTypingActivity);
					if (process.platform === "linux") {
						hook.off("mousemove", onMouseMove);
					}
				} else if (typeof hook.removeListener === "function") {
					if (onCommand) {
						hook.removeListener("keydown", onCommand.keydown);
						hook.removeListener("keyup", onCommand.keyup);
					}
					hook.removeListener("mousedown", onMouseDown);
					hook.removeListener("mouseup", onMouseUp);
					hook.removeListener("keydown", onTypingActivity);
					if (process.platform === "linux") {
						hook.removeListener("mousemove", onMouseMove);
					}
				}
			} catch {
				// ignore listener cleanup errors
			}

			try {
				if (typeof hook.stop === "function") {
					hook.stop();
				}
			} catch {
				// ignore hook shutdown errors
			}
		});

		hook.start();
		if (onCommand && process.platform === "linux") {
			stopLayout = watchX11Layout(onCommand.applyX11Layout);
		}
	} catch (error) {
		if (!hasLoggedInteractionHookFailure) {
			setHasLoggedInteractionHookFailure(true);
			console.warn("[CursorTelemetry] Global interaction capture unavailable:", error);
		}
	}
}
