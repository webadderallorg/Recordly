import { describe, expect, it } from "vitest";
import {
	DEFAULT_PAUSE_RECORDING_SHORTCUT,
	formatGlobalShortcut,
	keyFromCode,
	keyFromEvent,
	toAccelerator,
	validateGlobalShortcut,
} from "./globalShortcut";

describe("global recording shortcuts", () => {
	it("keeps the original pause shortcut as the default", () => {
		expect(toAccelerator(DEFAULT_PAUSE_RECORDING_SHORTCUT)).toBe("CommandOrControl+Alt+P");
		expect(formatGlobalShortcut(DEFAULT_PAUSE_RECORDING_SHORTCUT, false)).toBe("Ctrl+Alt+P");
		expect(formatGlobalShortcut(DEFAULT_PAUSE_RECORDING_SHORTCUT, true)).toBe("⌘⌥P");
	});

	it("maps physical keys independent of keyboard layout and modifiers", () => {
		expect(keyFromCode("KeyQ")).toBe("q");
		expect(keyFromCode("Digit1")).toBe("1");
		expect(keyFromCode("Numpad7")).toBe("7");
		expect(keyFromCode("F9")).toBe("f9");
		expect(keyFromCode("F25")).toBeNull();
		expect(keyFromCode("Space")).toBe("space");
		expect(keyFromCode("ArrowLeft")).toBe("left");
		expect(keyFromCode("Semicolon")).toBeNull();
	});

	it("follows the keyboard layout for letters and falls back to the physical key", () => {
		// AZERTY: the key labelled Q sits where QWERTY has A.
		expect(keyFromEvent({ key: "q", code: "KeyA" })).toBe("q");
		expect(keyFromEvent({ key: "Q", code: "KeyA" })).toBe("q");
		// macOS Option+P types "π"; Shift+1 types "!".
		expect(keyFromEvent({ key: "π", code: "KeyP" })).toBe("p");
		expect(keyFromEvent({ key: "!", code: "Digit1" })).toBe("1");
		expect(keyFromEvent({ key: "F9", code: "F9" })).toBe("f9");
		expect(keyFromEvent({ key: ";", code: "Semicolon" })).toBeNull();
	});

	it("builds Electron accelerators", () => {
		expect(toAccelerator({ key: "space", ctrl: true, shift: true })).toBe(
			"CommandOrControl+Shift+Space",
		);
		expect(toAccelerator({ key: "f8" })).toBe("F8");
		expect(toAccelerator({ key: "up", alt: true })).toBe("Alt+Up");
	});

	it("requires a modifier unless a function key is used", () => {
		expect(validateGlobalShortcut({ key: "p" })).toMatch(/Ctrl\/Cmd or Alt/);
		expect(validateGlobalShortcut({ key: "p", shift: true })).toMatch(/Ctrl\/Cmd or Alt/);
		expect(validateGlobalShortcut({ key: "p", alt: true })).toBeNull();
		expect(validateGlobalShortcut({ key: "f10" })).toBeNull();
		expect(validateGlobalShortcut({ key: ";", ctrl: true })).not.toBeNull();
		expect(validateGlobalShortcut({ key: "p", ctrl: "yes" })).not.toBeNull();
		expect(validateGlobalShortcut(null)).not.toBeNull();
	});
});
