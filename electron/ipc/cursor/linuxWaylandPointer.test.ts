import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	createEvdevPointerDecoder,
	createWaylandButtonRouter,
	type EvdevPointerEvent,
	getHyprlandSocketPath,
	matchesPointerSeat,
	openEvdevDevice,
	parseHyprlandCursorPos,
	parsePointerDevices,
	parsePointerEventDevices,
	startLinuxWaylandPointerCapture,
	TAP_MAX_DURATION_MS,
	tappingEnabled,
	windowMatchesFrame,
} from "./linuxWaylandPointer";

vi.mock("../paths/binaries", () => ({
	getLinuxPortalCaptureBinaryPath: () => {
		throw new Error("no native helper");
	},
}));
const EV_KEY = 0x01;
const EV_SYN = 0x00;

function inputEvents(...events: Array<[type: number, code: number, value: number]>) {
	events.push([EV_SYN, 0, 0]);
	const buffer = Buffer.alloc(events.length * 24);
	events.forEach(([type, code, value], index) => {
		buffer.writeUInt16LE(type, index * 24 + 16);
		buffer.writeUInt16LE(code, index * 24 + 18);
		buffer.writeInt32LE(value, index * 24 + 20);
	});
	return buffer;
}

function stamped(buffer: Buffer, ms: number) {
	for (let i = 0; i < buffer.length; i += 24) {
		buffer.writeBigInt64LE(BigInt(Math.floor(ms / 1000)), i);
		buffer.writeBigInt64LE(BigInt((ms % 1000) * 1000), i + 8);
	}
	return buffer;
}

function decodeAll(chunks: Array<[nowMs: number, buffer: Buffer]>) {
	const events: EvdevPointerEvent[] = [];
	const { decode, updatePoint } = createEvdevPointerDecoder((event) => events.push(event), {
		multitouch: true,
		x: 20,
		y: 20,
	});
	updatePoint({ x: 10, y: 10 });
	for (const [nowMs, buffer] of chunks) decode(stamped(buffer, nowMs));
	return events;
}

describe("Hyprland IPC", () => {
	it("builds the socket path from the instance signature", () => {
		expect(
			getHyprlandSocketPath({
				HYPRLAND_INSTANCE_SIGNATURE: "abc",
				XDG_RUNTIME_DIR: "/run/user/1000",
			}),
		).toBe(path.join("/run/user/1000", "hypr", "abc", ".socket.sock"));
		expect(getHyprlandSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBeNull();
		expect(
			getHyprlandSocketPath({ HYPRLAND_INSTANCE_SIGNATURE: "../x", XDG_RUNTIME_DIR: "/run" }),
		).toBeNull();
	});

	it("parses the cursor position reply", () => {
		expect(parseHyprlandCursorPos('{"x": 496, "y": 302}')).toEqual({ x: 496, y: 302 });
		expect(parseHyprlandCursorPos("unknown request")).toBeNull();
		expect(parseHyprlandCursorPos('{"x": "1"}')).toBeNull();
	});
});

it("lists only the evdev nodes of mouse-like devices", () => {
	const devices = [
		'N: Name="AT Translated Set 2 keyboard"\nH: Handlers=sysrq kbd event0 leds',
		'N: Name="DualPoint Stick"\nH: Handlers=event10 mouse0 ',
		'N: Name="DLL079F:01 044E:120B"\nH: Handlers=event11 mouse1 ',
	].join("\n\n");
	expect(parsePointerEventDevices(devices)).toEqual(["/dev/input/event10", "/dev/input/event11"]);
});

describe("evdev pointer decoder", () => {
	it("reports physical button presses and releases", () => {
		expect(
			decodeAll([
				[0, inputEvents([EV_KEY, 0x110, 1], [EV_SYN, 0, 0])],
				[50, inputEvents([EV_KEY, 0x110, 0], [EV_KEY, 0x111, 1], [EV_KEY, 0x112, 2])],
			]),
		).toEqual([
			{ kind: "button", button: 1, pressed: true },
			{ kind: "button", button: 1, pressed: false },
			{ kind: "button", button: 2, pressed: true },
		]);
	});

	it("turns short one- and two-finger touches into taps", () => {
		expect(
			decodeAll([
				[0, inputEvents([EV_KEY, 0x145, 1], [EV_KEY, 0x14a, 1])],
				[90, inputEvents([EV_KEY, 0x145, 0], [EV_KEY, 0x14a, 0])],
				[500, inputEvents([EV_KEY, 0x14d, 1], [EV_KEY, 0x14a, 1])],
				[600, inputEvents([EV_KEY, 0x14d, 0], [EV_KEY, 0x14a, 0])],
			]),
		).toEqual([
			{ kind: "tap", button: 1 },
			{ kind: "tap", button: 2 },
		]);
	});

	it("ignores long touches and clickpad presses as taps", () => {
		const events = decodeAll([
			[0, inputEvents([EV_KEY, 0x14a, 1])],
			[TAP_MAX_DURATION_MS + 1, inputEvents([EV_KEY, 0x14a, 0])],
			[1_000, inputEvents([EV_KEY, 0x14a, 1], [EV_KEY, 0x110, 1])],
			[1_050, inputEvents([EV_KEY, 0x110, 0], [EV_KEY, 0x14a, 0])],
		]);
		expect(events.filter((event) => event.kind === "tap")).toEqual([]);
		expect(events.filter((event) => event.kind === "button")).toHaveLength(2);
	});
});

it("uses event timestamps when a delayed read contains a whole gesture", () => {
	const events: EvdevPointerEvent[] = [];
	const decoder = createEvdevPointerDecoder((e) => events.push(e));
	decoder.updatePoint({ x: 0, y: 0 });
	decoder.decode(
		Buffer.concat([
			stamped(inputEvents([EV_KEY, 0x14a, 1]), 900),
			stamped(inputEvents([EV_KEY, 0x14a, 0]), 1200),
			stamped(inputEvents([EV_KEY, 0x14a, 1]), 1400),
			stamped(inputEvents([EV_KEY, 0x14a, 0]), 1490),
		]),
	);
	expect(events).toEqual([{ kind: "tap", button: 1 }]);
});

it("rejects scrolling without cursor movement and tracks touch slots separately", () => {
	const gesture = (distance: number) =>
		decodeAll([
			[
				0,
				inputEvents(
					[EV_KEY, 0x14a, 1],
					[EV_KEY, 0x14d, 1],
					[3, 0x36, 40],
					[3, 0x2f, 1],
					[3, 0x36, 400],
				),
			],
			[
				90,
				inputEvents(
					[3, 0x36, 400 + distance],
					[EV_SYN, 0, 0],
					[3, 0x36, 400],
					[EV_KEY, 0x14a, 0],
				),
			],
		]);
	expect(gesture(30)).toEqual([]);
	expect(gesture(1)).toEqual([{ kind: "tap", button: 2 }]);
});

it("requires a known point throughout the tap and rejects out-and-back motion", () => {
	const events: EvdevPointerEvent[] = [];
	const { decode, updatePoint } = createEvdevPointerDecoder((e) => events.push(e));
	const begin = () => decode(inputEvents([EV_KEY, 0x14a, 1]));
	const end = () => decode(stamped(inputEvents([EV_KEY, 0x14a, 0]), 100));
	const point = { x: 2, y: 3 };
	begin();
	updatePoint(point);
	end();
	begin();
	updatePoint({ x: 22, y: 3 });
	updatePoint(point);
	end();
	begin();
	updatePoint(null);
	end();
	decode(inputEvents([EV_KEY, 0x110, 1]));
	expect(events).toEqual([{ kind: "button", button: 1, pressed: true }]);
});

it("drops an outstanding cursor reply after capture stops", async () => {
	const { default: net } = await import("node:net");
	const { default: fs } = await import("node:fs/promises");
	const socket = new net.Socket();
	vi.spyOn(net, "createConnection").mockReturnValue(socket);
	vi.spyOn(fs, "readFile").mockResolvedValue("");
	vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", "fixture");
	vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000");
	const onPoint = vi.fn();
	const stop = startLinuxWaylandPointerCapture({
		onPoint,
		onButton: vi.fn(),
		isCurrentPress: () => true,
	});
	try {
		stop();
		socket.emit("data", Buffer.from('{"x":12,"y":99}'));
		socket.emit("end");
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(onPoint).not.toHaveBeenCalled();
	} finally {
		stop();
		socket.destroy();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	}
});

it("measures diagonal travel in millimeters and ignores legacy axis handoff", () => {
	const events: EvdevPointerEvent[] = [];
	const d = createEvdevPointerDecoder((e) => events.push(e), { multitouch: true, x: 37, y: 50 });
	d.updatePoint({ x: 1, y: 1 });
	for (const y of [20, 50]) {
		d.decode(
			inputEvents(
				[EV_KEY, 0x14a, 1],
				[EV_KEY, 0x14d, 1],
				[3, 0, 100],
				[3, 0x35, 100],
				[3, 0x36, 100],
				[EV_SYN, 0, 0],
				[3, 0x35, 137],
				[3, 0x36, 100 + y],
				[3, 0x2f, 1],
				[3, 0x35, 500],
				[3, 0x2f, 0],
				[3, 0x39, -1],
				[3, 0, 500],
				[EV_KEY, 0x14a, 0],
			),
		);
	}
	expect(events).toEqual([{ kind: "tap", button: 2 }]);
});

it("counts a physical press preceding contact exactly once", () => {
	expect(
		decodeAll([
			[
				0,
				inputEvents(
					[EV_KEY, 0x110, 1],
					[EV_KEY, 0x14a, 1],
					[EV_KEY, 0x110, 0],
					[EV_KEY, 0x14a, 0],
				),
			],
		]),
	).toEqual([
		{ kind: "button", button: 1, pressed: true },
		{ kind: "button", button: 1, pressed: false },
	]);
});

it("tracks coordinates delivered before touch-down", () => {
	expect(
		decodeAll([
			[0, inputEvents([3, 0x39, 5], [3, 0x36, 100], [EV_KEY, 0x14a, 1], [EV_KEY, 0x14d, 1])],
			[55, inputEvents([3, 0x36, 200])],
			[90, inputEvents([3, 0x39, -1], [EV_KEY, 0x14a, 0])],
		]),
	).toEqual([]);
});
it("measures motion from contact positions reported before touch-down", () => {
	expect(
		decodeAll([
			[0, inputEvents([3, 0x39, 5], [3, 0x36, 100])],
			[10, inputEvents([3, 0x36, 200], [EV_KEY, 0x14a, 1], [EV_KEY, 0x14d, 1])],
			[90, inputEvents([3, 0x39, -1], [EV_KEY, 0x14a, 0])],
		]),
	).toEqual([]);
});
it("evaluates simultaneous axis updates at frame boundaries", () => {
	expect(
		decodeAll([
			[0, inputEvents([EV_KEY, 0x14a, 1], [3, 0x35, 10], [3, 0x36, 10])],
			[30, inputEvents([3, 0x36, 34])],
			[60, inputEvents([3, 0x35, 34], [3, 0x36, 10])],
			[90, inputEvents([EV_KEY, 0x14a, 0])],
		]),
	).toEqual([{ kind: "tap", button: 1 }]);
});
it("keeps physical clicks when tap-to-click is disabled or unknown", () => {
	expect(tappingEnabled('{"int":1}')).toBe(true);
	expect(
		tappingEnabled('{"option": "input:touchpad:tap-to-click", "bool": true, "set": false }'),
	).toBe(true);
	for (const value of ['{"int":0}', '{"bool":false}', "bad", "{}", null])
		expect(tappingEnabled(value)).toBe(false);
	const events: EvdevPointerEvent[] = [];
	const decoder = createEvdevPointerDecoder((e) => events.push(e), undefined, false);
	decoder.updatePoint({ x: 1, y: 1 });
	decoder.decode(
		inputEvents([EV_KEY, 0x14a, 1], [EV_KEY, 0x14a, 0], [EV_SYN, 0, 0], [EV_KEY, 0x110, 1]),
	);
	expect(events).toEqual([{ kind: "button", button: 1, pressed: true }]);
});

it("ends held presses and suppresses uncertain taps after evdev overflow", () => {
	expect(
		decodeAll([
			[0, inputEvents([EV_KEY, 0x110, 1])],
			[10, inputEvents([EV_SYN, 3, 0], [EV_KEY, 0x111, 1])],
			[20, inputEvents([EV_KEY, 0x14a, 1])],
			[90, inputEvents([EV_KEY, 0x14a, 0])],
			[100, inputEvents([EV_KEY, 0x111, 1])],
		]),
	).toEqual([
		{ kind: "button", button: 1, pressed: true },
		{ kind: "button", button: 1, pressed: false },
		{ kind: "button", button: 2, pressed: true },
	]);
});

it("ends a shared press at the latest release even with out-of-order device reads", () => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const a = device("a"),
		b = device("b");
	b({ kind: "button", button: 1, pressed: true }, 300);
	a({ kind: "button", button: 1, pressed: true }, 100);
	b({ kind: "button", button: 1, pressed: false }, 400);
	a({ kind: "button", button: 1, pressed: false }, 350);
	flush();
	expect(onButton.mock.calls).toEqual([
		[1, true, 100, 100],
		[1, false, 400, 100],
	]);
});

it("preserves disjoint clicks when devices drain in reverse order", () => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const a = device("a"),
		b = device("b");
	b({ kind: "button", button: 1, pressed: true }, 300);
	a({ kind: "button", button: 1, pressed: true }, 100);
	a({ kind: "button", button: 1, pressed: false }, 200);
	b({ kind: "button", button: 1, pressed: false }, 400);
	flush();
	expect(onButton.mock.calls).toEqual([
		[1, true, 100, 100],
		[1, false, 200, 100],
		[1, true, 300, 300],
		[1, false, 400, 300],
	]);
});

it("keeps an overlapping mouse hold open past the end of a tap", () => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const mouse = device("mouse");
	mouse({ kind: "button", button: 1, pressed: true }, 150);
	mouse({ kind: "button", button: 1, pressed: false }, 250);
	device("pad")({ kind: "tap", button: 1 }, 100, 190);
	flush();
	expect(onButton.mock.calls).toEqual([
		[1, true, 100, 100],
		[1, false, 250, 100],
	]);
});

it("does not replay a touch over a physical click from a previous batch", () => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const mouse = device("mouse");
	mouse({ kind: "button", button: 1, pressed: true }, 150);
	mouse({ kind: "button", button: 1, pressed: false }, 175);
	flush();
	device("pad")({ kind: "tap", button: 1 }, 100, 190);
	flush();
	expect(onButton.mock.calls).toEqual([
		[1, true, 150, 150],
		[1, false, 175, 150],
	]);
});

it.each([
	true,
	false,
])("retains a delayed earlier tap when the newer mouse press is closed=%s", (closed) => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const mouse = device("mouse");
	mouse({ kind: "button", button: 1, pressed: true }, 150);
	if (closed) mouse({ kind: "button", button: 1, pressed: false }, 175);
	flush();
	device("pad")({ kind: "tap", button: 1 }, 50, 100);
	flush();
	if (!closed) mouse({ kind: "button", button: 1, pressed: false }, 175);
	flush();
	expect(onButton.mock.calls).toHaveLength(4);
	expect(onButton).toHaveBeenCalledWith(1, true, 50, 50);
	expect(onButton).toHaveBeenCalledWith(1, false, 100, 50);
	expect(onButton).toHaveBeenCalledWith(1, false, 175, 150);
});

it("coalesces late touches across pads without ending a newer physical press", () => {
	const onButton = vi.fn(() => true);
	const { device, flush } = createWaylandButtonRouter(
		{ onButton, isCurrentPress: () => true },
		() => false,
	);
	const mouse = device("mouse");
	mouse({ kind: "button", button: 1, pressed: true }, 150);
	flush();
	device("pad2")({ kind: "tap", button: 1 }, 70, 120);
	device("pad1")({ kind: "tap", button: 1 }, 50, 100);
	flush();
	mouse({ kind: "button", button: 1, pressed: false }, 190);
	flush();
	expect(onButton.mock.calls).toEqual([
		[1, true, 150, 150],
		[1, true, 50, 50],
		[1, false, 120, 50],
		[1, false, 190, 150],
	]);
});

it("retains exact device identities, ignoring invalid input paths and incomplete metadata", () => {
	const id = { dev: "1", ino: "9007199254740993", rdev: "900", ctimeNs: "1790000000000000001" };
	const geometry = { x: 12, y: 20, multitouch: true };
	const input = JSON.stringify({
		event2: { ...id, geometry },
		event5: { ...id, geometry: null },
		"../event6": id,
		event9: { ...id, dev: 9 },
		event8: {},
	});
	const devices = parsePointerDevices(input);
	expect(devices.map((d) => d.path)).toEqual(["/dev/input/event2", "/dev/input/event5"]);
	expect(devices[0].identity.ino).toBe(9007199254740993n);
	expect(devices[0].identity.ctimeNs).toBe(1790000000000000001n);
	expect(devices[0].geometry).toEqual(geometry);
	expect(devices[1].geometry).toBeUndefined();
	expect(parsePointerDevices("{}")).toEqual([]);
});
it("ignores other seats and devices excluded from libinput", () => {
	expect(matchesPointerSeat("E:ID_INPUT_MOUSE=1", "seat0")).toBe(true);
	expect(matchesPointerSeat("", "seat2")).toBe(false);
	expect(matchesPointerSeat("E:ID_SEAT=seat2", "seat0")).toBe(false);
	expect(matchesPointerSeat("E:ID_SEAT=seat2", "seat2")).toBe(true);
	expect(matchesPointerSeat("E:LIBINPUT_IGNORE_DEVICE=1", "seat0")).toBe(false);
});

it("closes a replaced input node without reading and drops late data on shutdown", async () => {
	const { default: fsp } = await import("node:fs/promises");
	const identity = { dev: 1n, ino: 2n, rdev: 3n, ctimeNs: 4n };
	const close = vi.fn(async () => undefined);
	const read = vi.fn(async () => ({ bytesRead: 24 }));
	const handle = {
		stat: async () => ({ ...identity, isCharacterDevice: () => true }),
		close,
		read,
	};
	const open = vi
		.spyOn(fsp, "open")
		.mockResolvedValue(handle as unknown as import("node:fs/promises").FileHandle);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const data = vi.fn(),
			disconnect = vi.fn();
		expect(
			await openEvdevDevice("/dev/input/event4", { ...identity, ino: 9n }, data, disconnect),
		).toBeNull();
		expect(close).toHaveBeenCalledOnce();
		expect(read).not.toHaveBeenCalled();
		const reader = await openEvdevDevice("/dev/input/event4", identity, data, disconnect);
		const draining = reader!.drain();
		reader!.stop();
		reader!.stop();
		await draining;
		expect(close).toHaveBeenCalledTimes(2);
		expect(data).not.toHaveBeenCalled();
		expect(disconnect).not.toHaveBeenCalled();
	} finally {
		open.mockRestore();
		warn.mockRestore();
	}
});

it.skipIf(process.platform === "win32")(
	"discards pending reads from a real device on shutdown",
	async () => {
		const fs = await import("node:fs/promises");
		const onData = vi.fn();
		const disconnect = vi.fn();
		const reader = await openEvdevDevice(
			"/dev/null",
			await fs.stat("/dev/null", { bigint: true }),
			onData,
			disconnect,
		);
		expect(reader).not.toBeNull();
		const drain = reader!.drain();
		reader!.stop();
		reader!.stop();
		await drain;
		expect(onData).not.toHaveBeenCalled();
		expect(disconnect).not.toHaveBeenCalled();
	},
);

it.skipIf(process.platform === "win32")(
	"reports EOF once when an active device disconnects",
	async () => {
		const fs = await import("node:fs/promises");
		const onData = vi.fn();
		const disconnect = vi.fn();
		const reader = await openEvdevDevice(
			"/dev/null",
			await fs.stat("/dev/null", { bigint: true }),
			onData,
			disconnect,
		);
		expect(reader).not.toBeNull();
		await reader!.drain();
		expect(onData).not.toHaveBeenCalled();
		expect(disconnect).toHaveBeenCalledOnce();
	},
);

it("treats a frame as window-sized when a window has that physical size", () => {
	const monitors = [
		{ id: 0, scale: 1 },
		{ id: 1, scale: 2 },
	];
	const frame = { width: 1920, height: 1080 };
	expect(windowMatchesFrame([{ monitor: 0, size: [1920, 1080] }], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([{ monitor: 1, size: [960, 540] }], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([{ monitor: 0, size: [1080, 1920] }], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([{ monitor: 0, size: [1354, 716] }], monitors, frame)).toBe(false);
	expect(windowMatchesFrame([{ monitor: 1, size: [1920, 1080] }], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([{ monitor: 2, size: [960, 540] }], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([{}], monitors, frame)).toBe(true);
	expect(windowMatchesFrame([], [], frame)).toBe(true);
	expect(windowMatchesFrame([], monitors, frame)).toBe(false);
	for (const unknown of [null, "bad", {}])
		expect(windowMatchesFrame(unknown, monitors, frame)).toBe(true);
});
