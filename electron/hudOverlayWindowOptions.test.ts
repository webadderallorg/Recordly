import { describe, expect, it } from "vitest";
import {
	getHudOverlayTaskbarOptions,
	setTeleprompterFocus,
	supportsResizableHudOverlay,
	supportsX11HudWindowDrag,
} from "./hudOverlayWindowOptions";

it("uses programmatic HUD movement for X11 and an explicit XWayland launch", () => {
	const x11 = { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" };
	const wayland = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" };
	expect(supportsX11HudWindowDrag("linux", x11)).toBe(true);
	expect(supportsX11HudWindowDrag("linux", wayland, "x11")).toBe(true);
	expect(supportsX11HudWindowDrag("linux", wayland)).toBe(false);
	expect(supportsX11HudWindowDrag("linux", x11, "wayland")).toBe(false);
	expect(supportsX11HudWindowDrag("linux", {})).toBe(false);
	expect(supportsX11HudWindowDrag("darwin", x11)).toBe(false);
});

it("keeps the fixed HUD unless Wayland resizing is explicitly requested", () => {
	const session = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" };
	expect(supportsResizableHudOverlay("linux", session)).toBe(false);
	expect(supportsResizableHudOverlay("linux", session, "wayland")).toBe(false);
	const optIn = { RECORDLY_WAYLAND_RESIZABLE_HUD: "1" };
	const wayland = { ...session, ...optIn };
	const x11 = { ...optIn, XDG_SESSION_TYPE: "x11" };
	expect(supportsResizableHudOverlay("linux", wayland)).toBe(true);
	expect(supportsResizableHudOverlay("linux", wayland, "auto")).toBe(true);
	expect(supportsResizableHudOverlay("linux", x11, "wayland")).toBe(true);
	expect(supportsResizableHudOverlay("linux", x11)).toBe(false);
	expect(supportsResizableHudOverlay("linux", optIn)).toBe(false);
	expect(supportsResizableHudOverlay("linux", optIn, "x11")).toBe(false);
	expect(supportsResizableHudOverlay("linux", wayland, "x11")).toBe(false);
	expect(supportsResizableHudOverlay("darwin", wayland)).toBe(false);
	expect(supportsResizableHudOverlay("win32", wayland)).toBe(false);
});

describe("getHudOverlayTaskbarOptions", () => {
	it("keeps a focusable HUD in the Windows taskbar", () => {
		expect(getHudOverlayTaskbarOptions("win32")).toEqual({
			skipTaskbar: false,
			focusable: true,
		});
	});

	it("uses a non-activating macOS panel so HUD clicks do not raise Home", () => {
		expect(getHudOverlayTaskbarOptions("darwin")).toEqual({
			skipTaskbar: true,
			focusable: true,
			type: "panel",
		});
	});

	it("keeps the Linux HUD non-focusable and out of the taskbar", () => {
		expect(getHudOverlayTaskbarOptions("linux")).toEqual({
			skipTaskbar: true,
			focusable: false,
		});
	});
});

it("releases only the active panel after repeated script focus requests", () => {
	let key = false;
	let releases = 0;
	const panel = {
		webContents: {
			focus: () => {
				key = true;
			},
		},
		isFocused: () => key,
		blur: () => {
			releases++;
			key = false;
		},
	};
	setTeleprompterFocus(panel, true);
	setTeleprompterFocus(panel, true);
	expect(key).toBe(true);
	setTeleprompterFocus(panel, false);
	setTeleprompterFocus(panel, false);
	expect(releases).toBe(1);
});
