import { describe, expect, it, vi } from "vitest";

import {
	confirmPortalDisplay,
	findPortalDisplayForFrame,
	getScreenSourceIdForDisplay,
	LINUX_PORTAL_SCREEN_SOURCE_ID,
	resolveDisplayMediaSource,
} from "./sourceMapping";

describe("getScreenSourceIdForDisplay", () => {
	it("keeps the live Electron screen source when one is available", () => {
		expect(
			getScreenSourceIdForDisplay({
				displayId: "42",
				matchedSourceId: "screen:42:0",
				platform: "linux",
			}),
		).toBe("screen:42:0");
	});

	it("routes unmatched Linux Wayland screens through the portal sentinel", () => {
		expect(
			getScreenSourceIdForDisplay({
				displayId: "42",
				env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
				matchedSourceId: null,
				platform: "linux",
			}),
		).toBe(LINUX_PORTAL_SCREEN_SOURCE_ID);
	});

	it("keeps unmatched Linux X11 screens on the explicit fallback id", () => {
		expect(
			getScreenSourceIdForDisplay({
				displayId: "42",
				env: { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" },
				matchedSourceId: null,
				platform: "linux",
			}),
		).toBe("screen:fallback:42");
	});

	it("keeps non-Linux unmatched screens on the explicit fallback id", () => {
		expect(
			getScreenSourceIdForDisplay({
				displayId: "42",
				matchedSourceId: undefined,
				platform: "win32",
			}),
		).toBe("screen:fallback:42");
	});
});

describe("display media source resolution", () => {
	for (const selectedSourceId of [null, "window:101:0", LINUX_PORTAL_SCREEN_SOURCE_ID]) {
		it(`waits for the delegated Wayland source (${selectedSourceId})`, async () => {
			const source = { id: "window:1:0:s", name: "", thumbnail: "pixels" };
			const getSources = vi.fn().mockResolvedValue([source]);
			expect(
				await resolveDisplayMediaSource({
					platform: "linux",
					env: { XDG_SESSION_TYPE: "wayland" },
					selectedSourceId,
					getSources,
				}),
			).toEqual({ id: source.id, name: source.name });
			expect(getSources).toHaveBeenCalledOnce();
		});
	}
	it("does not substitute an X11 display for a missing Wayland portal source", async () => {
		const getSources = vi.fn().mockResolvedValue([{ id: "screen:1:0", name: "Screen" }]);
		await expect(
			resolveDisplayMediaSource({
				platform: "linux",
				env: { XDG_SESSION_TYPE: "wayland" },
				selectedSourceId: LINUX_PORTAL_SCREEN_SOURCE_ID,
				getSources,
			}),
		).resolves.toBeNull();
	});
	it("returns only the requested X11 source and excludes preview pixels", async () => {
		const getSources = vi.fn().mockResolvedValue([
			{ id: "screen:1:0", name: "Screen" },
			{ id: "window:101:0", name: "Document", thumbnail: "pixels" },
		]);
		expect(
			await resolveDisplayMediaSource({
				platform: "linux",
				env: { XDG_SESSION_TYPE: "x11" },
				selectedSourceId: "window:101:0",
				getSources,
			}),
		).toEqual({ id: "window:101:0", name: "Document" });
	});
	it("does not record a different source if the selected window closes", async () => {
		const getSources = vi.fn().mockResolvedValue([{ id: "screen:1:0", name: "Screen" }]);
		expect(
			await resolveDisplayMediaSource({
				platform: "linux",
				env: { XDG_SESSION_TYPE: "x11" },
				selectedSourceId: "window:101:0",
				getSources,
			}),
		).toBeNull();
	});
	for (const selectedSourceId of [null, LINUX_PORTAL_SCREEN_SOURCE_ID]) {
		it(`does not open a portal or pick a default on X11 (${selectedSourceId})`, async () => {
			const getSources = vi.fn();
			expect(
				await resolveDisplayMediaSource({
					platform: "linux",
					env: { XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "wayland-0" },
					selectedSourceId,
					getSources,
				}),
			).toBeNull();
			expect(getSources).not.toHaveBeenCalled();
		});
	}
});

it("retains the portal display identity outside Electron's video object", async () => {
	const onPortalDisplay = vi.fn();
	const video = await resolveDisplayMediaSource({
		platform: "linux",
		env: { XDG_SESSION_TYPE: "wayland" },
		selectedSourceId: LINUX_PORTAL_SCREEN_SOURCE_ID,
		getSources: async () => [{ id: "screen:3:0:s", name: "Screen", display_id: "7" }],
		onPortalDisplay,
	});
	expect(video).toEqual({ id: "screen:3:0:s", name: "Screen" });
	expect(onPortalDisplay).toHaveBeenLastCalledWith("7");
});

describe("findPortalDisplayForFrame", () => {
	const laptop = { id: 1, bounds: { width: 1366, height: 768 }, scaleFactor: 1 };
	const hidpi = { id: 2, bounds: { width: 1280, height: 800 }, scaleFactor: 2 };

	it("identifies a monitor share by its physical size, including rotation", () => {
		expect(findPortalDisplayForFrame({ width: 1366, height: 768 }, [laptop, hidpi])).toBe("1");
		expect(findPortalDisplayForFrame({ width: 2560, height: 1600 }, [laptop, hidpi])).toBe("2");
		expect(findPortalDisplayForFrame({ width: 768, height: 1366 }, [laptop])).toBe("1");
	});

	it("treats a window-sized frame, an ambiguous size or bad input as no monitor", () => {
		expect(findPortalDisplayForFrame({ width: 1354, height: 716 }, [laptop])).toBeNull();
		expect(
			findPortalDisplayForFrame({ width: 1366, height: 768 }, [laptop, { ...laptop, id: 3 }]),
		).toBeNull();
		for (const frame of [
			undefined,
			null,
			{},
			{ width: "1366", height: 768 },
			{ width: 0, height: 0 },
		])
			expect(findPortalDisplayForFrame(frame, [laptop])).toBeNull();
	});
});

describe("opaque portal selections", () => {
	const displays = [
		{ id: 7, label: "Left", bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
		{ id: 3, label: "Right", bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
	];
	it("uses an identified display without a second picker", async () => {
		const ask = vi.fn();
		expect(await confirmPortalDisplay("7", displays, ask)).toBe("7");
		expect(ask).not.toHaveBeenCalled();
	});
	it("uses the explicitly confirmed display even when sizes match", async () => {
		expect(await confirmPortalDisplay(null, displays, async () => ({ response: 2 }))).toBe("3");
	});
	it("does not assume an opaque stream is the only display", async () => {
		expect(
			await confirmPortalDisplay(null, displays.slice(0, 1), async () => ({ response: 0 })),
		).toBeNull();
	});
});
