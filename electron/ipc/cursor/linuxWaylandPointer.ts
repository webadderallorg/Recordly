import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";

// Wayland gives clients no global pointer position or button events, and the
// Hyprland screencast portal offers no cursor metadata. Hyprland's IPC socket
// still reports the cursor position, and evdev (readable to the `input` group)
// still reports button presses, so together they replace uiohook there.

const INPUT_EVENT_SIZE = 24; // struct input_event on 64-bit Linux
const EV_KEY = 0x01;
const BTN_LEFT = 0x110;
const BTN_RIGHT = 0x111;
const BTN_MIDDLE = 0x112;
const BTN_TOOL_FINGER = 0x145;
const BTN_TOUCH = 0x14a;
const BTN_TOOL_DOUBLETAP = 0x14d;
const BTN_TOOL_TRIPLETAP = 0x14e;

/** libinput's tap timeout: a touch held longer than this is not a tap. */
export const TAP_MAX_DURATION_MS = 180;
/** A tap must not move the cursor further than this (logical px). */
export const TAP_MAX_CURSOR_TRAVEL_PX = 6;
const CURSOR_POLL_INTERVAL_MS = 16;
const EVDEV_POLL_INTERVAL_MS = 10;
const HYPRLAND_REQUEST_TIMEOUT_MS = 250;
const readFd = promisify(fs.read);

export type PointerButton = 1 | 2 | 3;
export type ScreenPoint = { x: number; y: number };

export function getHyprlandSocketPath(env: NodeJS.ProcessEnv = process.env): string | null {
	const signature = env.HYPRLAND_INSTANCE_SIGNATURE?.trim();
	const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
	if (!signature || !runtimeDir || signature.includes("/")) return null;
	return path.join(runtimeDir, "hypr", signature, ".socket.sock");
}

export function parseHyprlandCursorPos(response: string): ScreenPoint | null {
	try {
		const { x, y } = JSON.parse(response) as { x?: unknown; y?: unknown };
		return typeof x === "number" &&
			Number.isFinite(x) &&
			typeof y === "number" &&
			Number.isFinite(y)
			? { x, y }
			: null;
	} catch {
		return null;
	}
}

export function queryHyprlandCursorPos(socketPath: string): Promise<ScreenPoint | null> {
	return new Promise((resolve) => {
		let response = "";
		const socket = net.createConnection(socketPath);
		const finish = (point: ScreenPoint | null) => {
			socket.destroy();
			resolve(point);
		};
		socket.setTimeout(HYPRLAND_REQUEST_TIMEOUT_MS, () => finish(null));
		socket.on("connect", () => socket.write("j/cursorpos"));
		socket.on("data", (chunk) => {
			response += chunk.toString("utf8");
		});
		socket.on("end", () => finish(parseHyprlandCursorPos(response)));
		socket.on("error", () => finish(null));
	});
}

/** The evdev nodes of every device the kernel also exposes as a mouse. */
export function parsePointerEventDevices(procBusInputDevices: string): string[] {
	const devices: string[] = [];
	for (const block of procBusInputDevices.split(/\n\s*\n/)) {
		const handlers = block.match(/^H: Handlers=(.*)$/m)?.[1].split(/\s+/) ?? [];
		const eventNode = handlers.find((handler) => /^event\d+$/.test(handler));
		if (eventNode && handlers.some((handler) => /^mouse\d+$/.test(handler))) {
			devices.push(`/dev/input/${eventNode}`);
		}
	}
	return devices;
}

export type EvdevPointerEvent =
	| { kind: "button"; button: PointerButton; pressed: boolean }
	| { kind: "touch-start" }
	| { kind: "tap"; button: PointerButton };

/**
 * Decodes one device's input_event stream into button presses and touchpad
 * taps. Tap-to-click happens in libinput, so the kernel only reports the touch:
 * a short touch with no physical button press is a tap, its finger count picks
 * the button like libinput's default map (1 left, 2 right, 3 middle).
 */
export function createEvdevPointerDecoder(
	onEvent: (event: EvdevPointerEvent, nowMs: number) => void,
) {
	let touchStartedAtMs: number | null = null;
	let maxFingers = 0;
	let buttonPressedDuringTouch = false;

	const decodeKey = (code: number, value: number, nowMs: number) => {
		if (value === 2) return; // key repeat
		const pressed = value === 1;
		const button =
			code === BTN_LEFT ? 1 : code === BTN_RIGHT ? 2 : code === BTN_MIDDLE ? 3 : null;
		if (button) {
			if (touchStartedAtMs !== null) buttonPressedDuringTouch = true;
			onEvent({ kind: "button", button, pressed }, nowMs);
			return;
		}

		if (pressed) {
			const fingers =
				code === BTN_TOOL_FINGER
					? 1
					: code === BTN_TOOL_DOUBLETAP
						? 2
						: code === BTN_TOOL_TRIPLETAP
							? 3
							: 0;
			maxFingers = Math.max(maxFingers, fingers);
		}

		if (code !== BTN_TOUCH) return;
		if (pressed) {
			touchStartedAtMs = nowMs;
			maxFingers = Math.max(maxFingers, 1);
			buttonPressedDuringTouch = false;
			onEvent({ kind: "touch-start" }, nowMs);
			return;
		}

		const isTap =
			touchStartedAtMs !== null &&
			nowMs - touchStartedAtMs <= TAP_MAX_DURATION_MS &&
			!buttonPressedDuringTouch;
		if (isTap) {
			onEvent({ kind: "tap", button: maxFingers >= 3 ? 3 : maxFingers === 2 ? 2 : 1 }, nowMs);
		}
		touchStartedAtMs = null;
		maxFingers = 0;
	};

	return (buffer: Buffer, nowMs: number) => {
		for (
			let offset = 0;
			offset + INPUT_EVENT_SIZE <= buffer.length;
			offset += INPUT_EVENT_SIZE
		) {
			if (buffer.readUInt16LE(offset + 16) !== EV_KEY) continue;
			decodeKey(buffer.readUInt16LE(offset + 18), buffer.readInt32LE(offset + 20), nowMs);
		}
	};
}

/** Reads a device without parking a libuv thread on a blocking read. */
function pollEvdevDevice(devicePath: string, onData: (buffer: Buffer) => void) {
	let fd: number | null = null;
	let reading = false;
	const buffer = Buffer.alloc(INPUT_EVENT_SIZE * 64);

	try {
		fd = fs.openSync(devicePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
	} catch (error) {
		console.warn(`[CursorTelemetry] Cannot read ${devicePath}:`, (error as Error).message);
		return null;
	}

	const drain = async () => {
		if (fd === null || reading) return;
		reading = true;
		try {
			while (fd !== null) {
				const { bytesRead } = await readFd(fd, buffer, 0, buffer.length, null).catch(
					(error: NodeJS.ErrnoException) => {
						if (error.code === "EAGAIN") return { bytesRead: 0 };
						throw error;
					},
				);
				if (bytesRead <= 0) break;
				onData(buffer.subarray(0, bytesRead));
			}
		} catch (error) {
			if (fd !== null) {
				console.warn(
					`[CursorTelemetry] Stopped reading ${devicePath}:`,
					(error as Error).message,
				);
				stop();
			}
		} finally {
			reading = false;
		}
	};

	const timer = setInterval(() => void drain(), EVDEV_POLL_INTERVAL_MS);
	const stop = () => {
		clearInterval(timer);
		if (fd !== null) {
			const closingFd = fd;
			fd = null;
			fs.close(closingFd, () => undefined);
		}
	};
	return stop;
}

export function isLinuxWaylandPointerCaptureAvailable(env: NodeJS.ProcessEnv = process.env) {
	return getHyprlandSocketPath(env) !== null;
}

/**
 * Streams the Hyprland cursor position to `onPoint` and pointer presses to
 * `onButton`. Returns a function that stops every poller.
 */
export function startLinuxWaylandPointerCapture(handlers: {
	onPoint: (point: ScreenPoint) => void;
	onButton: (button: PointerButton, pressed: boolean) => void;
}): () => void {
	const socketPath = getHyprlandSocketPath();
	const stops: Array<() => void> = [];
	let latestPoint: ScreenPoint | null = null;
	let touchStartPoint: ScreenPoint | null = null;

	if (socketPath) {
		let polling = false;
		const timer = setInterval(() => {
			if (polling) return;
			polling = true;
			void queryHyprlandCursorPos(socketPath).then((point) => {
				polling = false;
				if (!point) return;
				latestPoint = point;
				handlers.onPoint(point);
			});
		}, CURSOR_POLL_INTERVAL_MS);
		stops.push(() => clearInterval(timer));
	}

	const onEvdevEvent = (event: EvdevPointerEvent) => {
		if (event.kind === "button") {
			handlers.onButton(event.button, event.pressed);
		} else if (event.kind === "touch-start") {
			touchStartPoint = latestPoint;
		} else {
			const travel =
				touchStartPoint && latestPoint
					? Math.hypot(
							latestPoint.x - touchStartPoint.x,
							latestPoint.y - touchStartPoint.y,
						)
					: 0;
			if (travel <= TAP_MAX_CURSOR_TRAVEL_PX) {
				handlers.onButton(event.button, true);
				handlers.onButton(event.button, false);
			}
		}
	};

	let stopped = false;
	void fsp
		.readFile("/proc/bus/input/devices", "utf8")
		.then((devices) => {
			const devicePaths = parsePointerEventDevices(devices);
			if (stopped) return;
			for (const devicePath of devicePaths) {
				const decode = createEvdevPointerDecoder(onEvdevEvent);
				const stop = pollEvdevDevice(devicePath, (buffer) => decode(buffer, Date.now()));
				if (stop) stops.push(stop);
			}
			console.log(
				`[CursorTelemetry] Wayland pointer capture reading ${devicePaths.join(", ")}`,
			);
		})
		.catch((error) => {
			console.warn("[CursorTelemetry] Cannot list input devices:", error);
		});

	return () => {
		stopped = true;
		for (const stop of stops.splice(0)) stop();
	};
}
