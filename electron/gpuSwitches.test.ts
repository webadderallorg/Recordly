import { describe, expect, it } from "vitest";

import {
	getGpuBlocklistOverrideSwitches,
	getGpuSwitches,
	shouldForceLinuxEgl,
} from "./gpuSwitches";

describe("shouldForceLinuxEgl", () => {
	it("does not force EGL in a Wayland session", () => {
		expect(
			shouldForceLinuxEgl({
				XDG_SESSION_TYPE: "wayland",
				WAYLAND_DISPLAY: "wayland-0",
			}),
		).toBe(false);
	});

	it("does not force EGL when Wayland is explicitly requested via Ozone", () => {
		expect(
			shouldForceLinuxEgl({
				OZONE_PLATFORM: "wayland",
				XDG_SESSION_TYPE: "x11",
			}),
		).toBe(false);
	});

	it("falls back to Electron's ozone hint when OZONE_PLATFORM is invalid", () => {
		expect(
			shouldForceLinuxEgl({
				OZONE_PLATFORM: "auto",
				ELECTRON_OZONE_PLATFORM_HINT: "wayland",
				XDG_SESSION_TYPE: "x11",
			}),
		).toBe(false);
	});

	it("does not force EGL in an X11 session", () => {
		expect(shouldForceLinuxEgl({ XDG_SESSION_TYPE: "x11" })).toBe(false);
	});

	it("does not confuse an explicit X11 session request with a supported GL implementation", () => {
		expect(
			shouldForceLinuxEgl({
				ELECTRON_OZONE_PLATFORM_HINT: "x11",
				WAYLAND_DISPLAY: "wayland-0",
			}),
		).toBe(false);
	});
	it("retains an explicit native EGL opt-in", () => {
		expect(shouldForceLinuxEgl({ RECORDLY_FORCE_EGL: "1" })).toBe(true);
		expect(shouldForceLinuxEgl({ RECORDLY_FORCE_EGL: " true " })).toBe(true);
		expect(shouldForceLinuxEgl({ RECORDLY_FORCE_EGL: "0" })).toBe(false);
	});
});

describe("getGpuSwitches", () => {
	it("keeps macOS audio in-process while preserving Metal and the capture workaround", () => {
		expect(getGpuSwitches("darwin", {})).toEqual({
			useAngle: "metal",
			disableFeatures: ["MacCatapLoopbackAudioForScreenShare", "AudioServiceOutOfProcess"],
			allowWebGlAfterGpuReset: true,
		});
	});

	it("leaves Windows audio process isolation enabled and allows software WebGL", () => {
		expect(getGpuSwitches("win32", {})).toEqual({
			useAngle: "d3d11",
			enableSoftwareWebGl: true,
			allowWebGlAfterGpuReset: true,
		});
	});

	it("keeps WebGL available after a GPU reset on every platform", () => {
		for (const platform of ["darwin", "win32", "linux", "freebsd"] as const) {
			expect(getGpuSwitches(platform, {}).allowWebGlAfterGpuReset).toBe(true);
		}
	});

	it("does not request software WebGL on macOS", () => {
		expect(getGpuSwitches("darwin", {}).enableSoftwareWebGl).toBeUndefined();
	});

	it("returns the Linux VAAPI workaround without forcing EGL on Wayland", () => {
		expect(
			getGpuSwitches("linux", {
				XDG_SESSION_TYPE: "wayland",
				WAYLAND_DISPLAY: "wayland-0",
			}),
		).toEqual({
			useGl: undefined,
			disableFeatures: ["VaapiVideoDecoder", "VaapiVideoEncoder"],
			enableSoftwareWebGl: true,
			allowWebGlAfterGpuReset: true,
		});
	});

	it("leaves Linux X11 GL selection to Chromium", () => {
		expect(getGpuSwitches("linux", { XDG_SESSION_TYPE: "x11" })).toEqual({
			useGl: undefined,
			disableFeatures: ["VaapiVideoDecoder", "VaapiVideoEncoder"],
			enableSoftwareWebGl: true,
			allowWebGlAfterGpuReset: true,
		});
	});
});

describe("getGpuBlocklistOverrideSwitches", () => {
	it("respects Chromium's GPU blocklist by default", () => {
		expect(getGpuBlocklistOverrideSwitches({})).toEqual([]);
		expect(getGpuBlocklistOverrideSwitches({ RECORDLY_IGNORE_GPU_BLOCKLIST: "0" })).toEqual([]);
	});

	it("forces the GPU path only when explicitly requested", () => {
		for (const value of ["1", "true", " TRUE "]) {
			expect(
				getGpuBlocklistOverrideSwitches({ RECORDLY_IGNORE_GPU_BLOCKLIST: value }),
			).toEqual(["ignore-gpu-blocklist", "enable-unsafe-webgpu", "enable-gpu-rasterization"]);
		}
	});

	it("keeps the GPU path for headless smoke-export benchmarks", () => {
		expect(getGpuBlocklistOverrideSwitches({ RECORDLY_SMOKE_EXPORT: "1" })).toHaveLength(3);
	});
});
