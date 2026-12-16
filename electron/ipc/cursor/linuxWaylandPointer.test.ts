import { describe, expect, it } from "vitest";
import {
	createEvdevPointerDecoder,
	type EvdevPointerEvent,
	getHyprlandSocketPath,
	parseHyprlandCursorPos,
	parsePointerEventDevices,
	TAP_MAX_DURATION_MS,
} from "./linuxWaylandPointer";

const EV_KEY = 0x01;
const EV_SYN = 0x00;

function inputEvents(...events: Array<[type: number, code: number, value: number]>) {
	const buffer = Buffer.alloc(events.length * 24);
	events.forEach(([type, code, value], index) => {
		buffer.writeUInt16LE(type, index * 24 + 16);
		buffer.writeUInt16LE(code, index * 24 + 18);
		buffer.writeInt32LE(value, index * 24 + 20);
	});
	return buffer;
}

function decodeAll(chunks: Array<[nowMs: number, buffer: Buffer]>) {
	const events: EvdevPointerEvent[] = [];
	const decode = createEvdevPointerDecoder((event) => events.push(event));
	for (const [nowMs, buffer] of chunks) decode(buffer, nowMs);
	return events;
}

describe("Hyprland IPC", () => {
	it("builds the socket path from the instance signature", () => {
		expect(
			getHyprlandSocketPath({
				HYPRLAND_INSTANCE_SIGNATURE: "abc",
				XDG_RUNTIME_DIR: "/run/user/1000",
			}),
		).toBe("/run/user/1000/hypr/abc/.socket.sock");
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
			{ kind: "touch-start" },
			{ kind: "tap", button: 1 },
			{ kind: "touch-start" },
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
