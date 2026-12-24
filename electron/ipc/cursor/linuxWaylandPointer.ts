import { execFile } from "node:child_process";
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
const EV_ABS = 0x03;
const ABS_X = 0;
const ABS_Y = 1;
const ABS_MT_SLOT = 0x2f;
const ABS_MT_POSITION_X = 0x35;
const ABS_MT_POSITION_Y = 0x36;
const ABS_MT_TRACKING_ID = 0x39;
const TAP_MAX_TRAVEL_MM = 1.3;
type TouchpadGeometry = { multitouch: boolean; x: number; y: number };
type Contact = { x?: number; y?: number; initialX?: number; initialY?: number };

type DeviceIdentity = Pick<fs.BigIntStats, "dev" | "ino" | "rdev" | "ctimeNs">;
type PointerDevice = { path: string; identity: DeviceIdentity; geometry?: TouchpadGeometry };
export function parsePointerDevices(reply: string): PointerDevice[] {
	const devices: PointerDevice[] = [];
	const data = JSON.parse(reply);
	if (!data || typeof data !== "object" || Array.isArray(data)) return devices;
	for (const [name, value] of Object.entries(data)) {
		if (!/^event[0-9]+$/.test(name) || !value || typeof value !== "object") continue;
		const { dev, ino, rdev, ctimeNs, geometry } = value as Record<string, unknown>;
		if (
			![dev, ino, rdev, ctimeNs].every(
				(n) => typeof n === "string" && /^[0-9]{1,20}$/.test(n),
			)
		)
			continue;
		const axes = geometry as TouchpadGeometry | undefined;
		devices.push({
			path: "/dev/input/" + name,
			identity: {
				dev: BigInt(String(dev)),
				ino: BigInt(String(ino)),
				rdev: BigInt(String(rdev)),
				ctimeNs: BigInt(String(ctimeNs)),
			},
			geometry:
				typeof axes?.multitouch === "boolean" &&
				Number.isInteger(axes.x) &&
				Number.isInteger(axes.y)
					? axes
					: undefined,
		});
	}
	return devices;
}

// Some builds omit the PipeWire helper. In those builds only admit
// physical buttons, with the same seat restriction as native capture.
export function matchesPointerSeat(properties: string, seat: string) {
	const assigned = properties.match(/^E:ID_SEAT=(.*)$/m)?.[1] ?? "seat0";
	return assigned === seat && !/^E:LIBINPUT_IGNORE_DEVICE=1$/m.test(properties);
}
async function fallbackPointerDevices(): Promise<PointerDevice[]> {
	const seat = process.env.XDG_SEAT || "seat0";
	const paths = parsePointerEventDevices(await fsp.readFile("/proc/bus/input/devices", "utf8"));
	const devices = await Promise.all(
		paths.map(async (devicePath) => {
			try {
				const identity = await fsp.lstat(devicePath, { bigint: true });
				if (!identity.isCharacterDevice()) return null;
				const dev = (
					await fsp.readFile(
						"/sys/class/input/" + path.basename(devicePath) + "/dev",
						"utf8",
					)
				).trim();
				if (!/^\d+:\d+$/.test(dev)) return null;
				let properties: string;
				try {
					properties = await fsp.readFile("/run/udev/data/c" + dev, "utf8");
				} catch (error) {
					if (
						(error as NodeJS.ErrnoException).code !== "ENOENT" ||
						fs.existsSync("/run/udev/data")
					)
						return null;
					properties = "";
				}
				return matchesPointerSeat(properties, seat) ? { path: devicePath, identity } : null;
			} catch {
				return null;
			}
		}),
	);
	const current = new Set(
		parsePointerEventDevices(await fsp.readFile("/proc/bus/input/devices", "utf8")),
	);
	return devices.filter((device) => device !== null).filter((device) => current.has(device.path));
}
async function pointerDevices(): Promise<PointerDevice[]> {
	try {
		const { getLinuxPortalCaptureBinaryPath } = await import("../paths/binaries");
		const { stdout } = await promisify(execFile)(
			getLinuxPortalCaptureBinaryPath(),
			["--pointer-devices"],
			{ timeout: 1000 },
		);
		return parsePointerDevices(stdout);
	} catch {
		console.warn(
			"[CursorTelemetry] Native device discovery unavailable. Using physical buttons only.",
		);
		return fallbackPointerDevices();
	}
}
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

function queryHyprland(socketPath: string, command: string): Promise<string | null> {
	return new Promise((resolve) => {
		let response = "";
		const socket = net.createConnection(socketPath);
		const finish = (point: string | null) => {
			socket.destroy();
			resolve(point);
		};
		socket.setTimeout(HYPRLAND_REQUEST_TIMEOUT_MS, () => finish(null));
		socket.on("connect", () => socket.write(command));
		socket.on("data", (chunk) => {
			response += chunk.toString("utf8");
		});
		socket.on("end", () => finish(response));
		socket.on("error", () => finish(null));
	});
}

// Hyprland exposes the global setting through getoption. If it is
// unavailable, keep physical clicks and avoid guessing from raw touches.
export function tappingEnabled(reply: string | null) {
	try {
		if (reply === null) return false;
		// Older Hyprland reports this option as an int, 0.57 as a bool.
		const option = JSON.parse(reply);
		return option?.int === 1 || option?.bool === true;
	} catch {
		return false;
	}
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
	| { kind: "tap"; button: PointerButton };

/**
 * Decodes one device's input_event stream into button presses and touchpad
 * taps. Tap-to-click happens in libinput, so the kernel only reports the touch:
 * a short touch with no physical button press is a tap, its finger count picks
 * the button like libinput's default map (1 left, 2 right, 3 middle).
 */
export function createEvdevPointerDecoder(
	onEvent: (event: EvdevPointerEvent, nowMs: number, releaseMs?: number) => void,
	geometry?: TouchpadGeometry,
	inferTaps = true,
) {
	let touchStartedAtMs: number | null = null;
	let maxFingers = 0;
	let point: ScreenPoint | null = null;
	let start: ScreenPoint | null = null;
	let slot = 0;
	const contacts = new Map<number, Contact>();
	const held = new Set<PointerButton>();
	let multitouch = geometry?.multitouch ?? false;
	let rawMotion = false;
	let release: number | null = null;
	const lifted = new Set<number>();
	const updatePoint = (next: ScreenPoint | null) => {
		point = next;
		// Once disqualified, returning to the initial point cannot restore a tap.
		if (
			start &&
			(!next || Math.hypot(next.x - start.x, next.y - start.y) > TAP_MAX_CURSOR_TRAVEL_PX)
		)
			start = null;
	};
	const decodeAxis = (code: number, value: number) => {
		if (code === ABS_MT_SLOT) {
			slot = value;
			multitouch = true;
			return;
		}
		if (code === ABS_MT_TRACKING_ID) {
			multitouch = true;
			if (value < 0) lifted.add(slot);
			else {
				lifted.delete(slot);
				contacts.delete(slot);
			}
			return;
		}
		const multi = code === ABS_MT_POSITION_X || code === ABS_MT_POSITION_Y;
		if (multi) multitouch = true;
		// Legacy X/Y can jump between stationary fingers on a slot handoff.
		if (!multi && (multitouch || (code !== ABS_X && code !== ABS_Y))) return;
		const id = multi ? slot : -1;
		const contact: Contact = contacts.get(id) ?? {};
		contacts.set(id, contact);
		if (code === ABS_X || code === ABS_MT_POSITION_X) contact.x = value;
		else contact.y = value;
	};
	// Contact coordinates can precede BTN_TOUCH. Compare only complete
	// frames, including the final positions of contacts lifted this frame.
	const finishFrame = () => {
		for (const [id, c] of contacts) {
			if (id === -1 && multitouch) continue;
			// A slot's baseline is its first complete position, even before
			// BTN_TOUCH: hid-multitouch can report contacts a frame early.
			c.initialX ??= c.x;
			c.initialY ??= c.y;
			if (!start) continue;
			const dx = (c.x ?? 0) - (c.initialX ?? 0);
			const dy = (c.y ?? 0) - (c.initialY ?? 0);
			if (geometry && geometry.x > 0 && geometry.y > 0) {
				if (Math.hypot(dx / geometry.x, dy / geometry.y) > TAP_MAX_TRAVEL_MM) start = null;
			} else if (dx || dy) rawMotion = true;
		}
		for (const id of lifted) contacts.delete(id);
		lifted.clear();
		if (release === null) return;
		if (
			start &&
			touchStartedAtMs !== null &&
			release >= touchStartedAtMs &&
			release - touchStartedAtMs <= TAP_MAX_DURATION_MS &&
			maxFingers <= 3 &&
			(maxFingers === 1 || !rawMotion)
		) {
			onEvent(
				{ kind: "tap", button: maxFingers === 3 ? 3 : maxFingers === 2 ? 2 : 1 },
				touchStartedAtMs,
				release,
			);
		}
		touchStartedAtMs = null;
		start = null;
		release = null;
		maxFingers = 0;
	};
	const decodeKey = (code: number, value: number, nowMs: number) => {
		if (value === 2) return; // key repeat
		const pressed = value === 1;
		const button =
			code === BTN_LEFT ? 1 : code === BTN_RIGHT ? 2 : code === BTN_MIDDLE ? 3 : null;
		if (button) {
			if (pressed) {
				held.add(button);
				start = null;
			} else held.delete(button);
			onEvent({ kind: "button", button, pressed }, nowMs);
			return;
		}

		if (!inferTaps) return;
		if (pressed) {
			if (code === 0x14f || code === 0x148) maxFingers = 4;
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
			start = held.size ? null : point;
			rawMotion = false;
			// Slots start fresh with each tracking ID. The legacy contact
			// persists between touches, so restart its baseline here.
			const legacy = contacts.get(-1);
			if (legacy) {
				legacy.initialX = undefined;
				legacy.initialY = undefined;
			}
		} else release = nowMs;
	};

	const endPresses = (nowMs: number) => {
		for (const button of held) onEvent({ kind: "button", button, pressed: false }, nowMs);
		held.clear();
	};
	let dropped = false;
	const decode = (buffer: Buffer) => {
		for (
			let offset = 0;
			offset + INPUT_EVENT_SIZE <= buffer.length;
			offset += INPUT_EVENT_SIZE
		) {
			const type = buffer.readUInt16LE(offset + 16);
			const code = buffer.readUInt16LE(offset + 18);
			const value = buffer.readInt32LE(offset + 20);
			if (dropped) {
				if (type === 0 && code === 0) dropped = false;
				continue;
			}
			if (type === 0 && code === 0) finishFrame();
			if (type === 0 && code === 3) {
				start = null;
				release = null;
				touchStartedAtMs = null;
				maxFingers = 0;
				contacts.clear();
				lifted.clear();
				// A lost release must not leave the recorded press open. Without
				// EVIOCGKEY we cannot prove all buttons are up again. Keep physical
				// events, but disable inferred taps until this device is reopened.
				endPresses(Date.now());
				inferTaps = false;
				dropped = true;
				slot = 0;
			}
			if (inferTaps && type === EV_ABS) decodeAxis(code, value);
			if (type !== EV_KEY) continue;
			// A single read can contain both ends of a long gesture.
			const timeMs =
				Number(buffer.readBigInt64LE(offset)) * 1000 +
				Number(buffer.readBigInt64LE(offset + 8)) / 1000;
			decodeKey(code, value, timeMs);
		}
	};
	return { decode, updatePoint, endPresses };
}

/** Reads a device without parking a libuv thread on a blocking read. */
export async function openEvdevDevice(
	devicePath: string,
	expected: DeviceIdentity,
	onData: (buffer: Buffer) => void,
	onDisconnect: (ms: number) => void,
) {
	let handle: fsp.FileHandle | undefined;
	try {
		handle = await fsp.open(
			devicePath,
			fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW,
		);
		const actual = await handle.stat({ bigint: true });
		if (
			!actual.isCharacterDevice() ||
			actual.dev !== expected.dev ||
			actual.ino !== expected.ino ||
			actual.rdev !== expected.rdev ||
			actual.ctimeNs !== expected.ctimeNs
		)
			throw new Error("Input device changed during discovery");
	} catch (error) {
		await handle?.close().catch(() => undefined);
		console.warn(`[CursorTelemetry] Cannot read ${devicePath}:`, (error as Error).message);
		return null;
	}
	const file = handle;
	const buffer = Buffer.alloc(INPUT_EVENT_SIZE * 64);
	let stopped = false;
	const stop = () => {
		if (stopped) return;
		stopped = true;
		// FileHandle.close waits for pending reads before releasing the descriptor.
		void file
			.close()
			.catch((error) => console.warn("[CursorTelemetry] Input close failed", error));
	};
	const drain = async () => {
		try {
			for (let batch = 0; batch < 16 && !stopped; batch++) {
				const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
				if (stopped) return;
				if (!bytesRead) {
					stop();
					onDisconnect(Date.now());
					return;
				}
				onData(buffer.subarray(0, bytesRead));
			}
		} catch (error) {
			if (stopped || (error as NodeJS.ErrnoException).code === "EAGAIN") return;
			console.warn(
				`[CursorTelemetry] Stopped reading ${devicePath}:`,
				(error as Error).message,
			);
			stop();
			onDisconnect(Date.now());
		}
	};
	return { stop, drain };
}

type FrameSize = { width: number; height: number };

// A fullscreen window has its monitor's size, so a frame that size can be either
// share. True when some window, in physical pixels, matches the frame.
export function windowMatchesFrame(clients: unknown, monitors: unknown, frame: FrameSize) {
	if (!Array.isArray(clients) || !Array.isArray(monitors) || !monitors.length) return true;
	const scales = new Map<unknown, number>();
	for (const monitor of monitors) {
		if (!Number.isInteger(monitor?.id) || !Number.isFinite(monitor.scale) || monitor.scale <= 0)
			return true;
		scales.set(monitor.id, monitor.scale);
	}
	return clients.some((client) => {
		const scale = scales.get(client?.monitor);
		if (!scale) return true;
		const [width, height] = Array.isArray(client?.size) ? client.size : [];
		if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
			return true;
		// XWayland clients can already report physical pixels.
		if (
			(width === frame.width && height === frame.height) ||
			(width === frame.height && height === frame.width)
		)
			return true;
		const w = Math.round(width * scale);
		const h = Math.round(height * scale);
		return (
			(w === frame.width && h === frame.height) || (w === frame.height && h === frame.width)
		);
	});
}

/** Unknown counts as a match, so an unidentified share keeps pointer capture off. */
export async function hyprlandWindowMatchesFrame(
	frame: FrameSize,
	env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
	const socketPath = getHyprlandSocketPath(env);
	if (!socketPath) return true;
	const [clients, monitors] = await Promise.all(
		["j/clients", "j/monitors"].map(async (command) => {
			try {
				return JSON.parse((await queryHyprland(socketPath, command)) ?? "null");
			} catch {
				return null;
			}
		}),
	);
	return windowMatchesFrame(clients, monitors, frame);
}

export function isLinuxWaylandPointerCaptureAvailable(env: NodeJS.ProcessEnv = process.env) {
	return getHyprlandSocketPath(env) !== null;
}

export function createWaylandButtonRouter(
	handlers: Pick<
		Parameters<typeof startLinuxWaylandPointerCapture>[0],
		"onButton" | "isCurrentPress" | "canJoinPress"
	>,
	stopped: () => boolean,
) {
	// The editor has one logical button per seat. Release it only when
	// the last contributing device lets go.
	const held = new Map<
		PointerButton,
		{ devices: Set<string>; down: number; latestRelease: number }
	>();
	// A touch is recognized only on lift. Prefer an already recorded
	// physical click if it overlapped a touch completed in a later batch.
	const recent: Array<{ button: PointerButton; start: number; end: number }> = [];
	const remember = (button: PointerButton, start: number, end: number) => {
		recent.push({ button, start, end });
		// Bound the history even during a long recording with a stalled reader.
		if (recent.length > 128) recent.shift();
	};
	const dispatch = (device: string, button: PointerButton, pressed: boolean, eventMs: number) => {
		if (stopped()) return;
		const owners = held.get(button);
		if (owners && !handlers.isCurrentPress(owners.down)) held.delete(button);
		const current = held.get(button);
		if (!pressed) {
			if (!current?.devices.delete(device)) return;
			current.latestRelease = Math.max(current.latestRelease, eventMs);
			if (!current.devices.size) {
				held.delete(button);
				remember(button, current.down, current.latestRelease);
				handlers.onButton(button, false, current.latestRelease, current.down);
			}
			return;
		}
		if (!handlers.isCurrentPress(eventMs)) return;

		if (current) {
			if (handlers.canJoinPress?.() !== false) current.devices.add(device);
			return;
		}
		if (handlers.onButton(button, true, eventMs, eventMs))
			held.set(button, { devices: new Set([device]), down: eventMs, latestRelease: eventMs });
	};
	// Drain all devices together. A slow read must not reorder a batch
	// according to libuv callback order.
	type Transition = {
		device: string;
		button: PointerButton;
		pressed: boolean;
		ms: number;
		tapEnd?: number;
	};
	const pending: Transition[] = [];
	const taps: Array<{ button: PointerButton; start: number; end: number }> = [];
	return {
		device:
			(id: string) =>
			(event: EvdevPointerEvent, ms: number, end = ms) => {
				const button = event.button;
				if (event.kind === "button")
					pending.push({ device: id, button, pressed: event.pressed, ms });
				else if (
					handlers.isCurrentPress(ms) &&
					!recent.some(
						(click) => click.button === button && ms < click.end && end > click.start,
					)
				)
					taps.push({ button, start: ms, end });
			},
		flush: () => {
			// Coalesce each button's touch intervals before emitting transitions.
			// This also covers taps completed before a newer held mouse press.
			const merged: typeof taps = [];
			for (const tap of taps
				.splice(0)
				.sort((a, b) => a.button - b.button || a.start - b.start)) {
				const previous = merged[merged.length - 1];
				if (previous && previous.button === tap.button && tap.start < previous.end)
					previous.end = Math.max(previous.end, tap.end);
				else merged.push(tap);
			}
			for (const { button, start, end } of merged) {
				pending.push(
					{ device: "tap", button, pressed: true, ms: start, tapEnd: end },
					{ device: "tap", button, pressed: false, ms: end },
				);
			}
			const events = pending.splice(0).sort((a, b) => a.ms - b.ms);
			for (const e of events) {
				const owner = held.get(e.button);
				// A late, completed tap can predate a still-held physical press.
				// Record its pair without disturbing the newer press.
				if (e.tapEnd !== undefined && owner && e.tapEnd <= owner.down) {
					if (
						!stopped() &&
						handlers.isCurrentPress(e.ms) &&
						handlers.onButton(e.button, true, e.ms, e.ms) &&
						!stopped()
					) {
						remember(e.button, e.ms, e.tapEnd);
						handlers.onButton(e.button, false, e.tapEnd, e.ms);
					}
					continue;
				}
				dispatch(e.device, e.button, e.pressed, e.ms);
			}
		},
	};
}
/**
 * Streams the Hyprland cursor position to `onPoint` and pointer presses to
 * `onButton`. Returns a function that stops every poller.
 */
export function startLinuxWaylandPointerCapture(handlers: {
	onPoint: (point: ScreenPoint) => void;
	onUnavailable?: () => void;
	onButton: (button: PointerButton, pressed: boolean, eventMs: number, downMs: number) => boolean;
	isCurrentPress: (time: number) => boolean;
	canJoinPress?: () => boolean;
}): () => void {
	const socketPath = getHyprlandSocketPath();
	if (!socketPath) return () => undefined;
	const stops: Array<() => void> = [];
	const decoders: ReturnType<typeof createEvdevPointerDecoder>[] = [];
	let stopped = false;
	let polling = false;
	let latestPoint: ScreenPoint | null = null;
	const poll = async () => {
		if (polling || stopped) return;
		polling = true;
		const response = await queryHyprland(socketPath, "j/cursorpos").catch(() => null);
		const point = response ? parseHyprlandCursorPos(response) : null;
		polling = false;
		if (stopped) return;
		latestPoint = point;
		for (const decoder of decoders) decoder.updatePoint(point);
		if (point) handlers.onPoint(point);
		else handlers.onUnavailable?.();
	};
	void poll();
	const timer = setInterval(poll, CURSOR_POLL_INTERVAL_MS);

	const router = createWaylandButtonRouter(handlers, () => stopped);
	void Promise.all([
		pointerDevices(),
		queryHyprland(socketPath, "j/getoption input:touchpad:tap-to-click").catch(() => null),
	])
		.then(async ([devices, setting]) => {
			if (stopped) return;
			const inferTaps =
				tappingEnabled(setting) &&
				!["0", "false"].includes(
					process.env.RECORDLY_PORTAL_TOUCHPAD_TAP?.toLowerCase() ?? "",
				);
			const drains: Array<() => Promise<void>> = [];
			await Promise.all(
				devices.map(async ({ path: devicePath, identity, geometry }) => {
					const decoder = createEvdevPointerDecoder(
						router.device(devicePath),
						geometry,
						inferTaps && geometry !== undefined,
					);
					const reader = await openEvdevDevice(
						devicePath,
						identity,
						decoder.decode,
						decoder.endPresses,
					);
					if (stopped) {
						reader?.stop();
						return;
					}
					if (reader) {
						decoder.updatePoint(latestPoint);
						decoders.push(decoder);
						stops.push(reader.stop);
						drains.push(reader.drain);
					}
				}),
			);
			if (stopped) return;
			console.log(`[CursorTelemetry] Wayland pointer capture opened ${stops.length} devices`);
			if (!drains.length) return;
			let draining = false;
			const drain = async () => {
				if (stopped || draining) return;
				draining = true;
				try {
					await Promise.all(drains.map((read) => read()));
					if (!stopped) router.flush();
				} catch (error) {
					console.warn("[CursorTelemetry] Input batch failed:", error);
				} finally {
					draining = false;
				}
			};
			const inputTimer = setInterval(() => void drain(), EVDEV_POLL_INTERVAL_MS);
			stops.push(() => clearInterval(inputTimer));
			void drain();
		})
		.catch((error) => {
			if (!stopped) console.warn("[CursorTelemetry] Cannot list input devices:", error);
		});

	return () => {
		stopped = true;
		clearInterval(timer);
		for (const stop of stops.splice(0)) stop();
	};
}
