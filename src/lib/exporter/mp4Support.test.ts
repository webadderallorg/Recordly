import { afterEach, describe, expect, it, vi } from "vitest";

import { getOrderedSupportedMp4EncoderCandidates, probeSupportedMp4Dimensions } from "./mp4Support";

describe("getOrderedSupportedMp4EncoderCandidates", () => {
	it("keeps hardware candidates ahead of a preferred software hint", () => {
		const candidates = getOrderedSupportedMp4EncoderCandidates({
			codec: "avc1.640033",
			preferredEncoderPath: {
				codec: "avc1.640033",
				hardwareAcceleration: "prefer-software",
			},
		});

		expect(candidates[0]).toEqual({
			codec: "avc1.640033",
			hardwareAcceleration: "prefer-hardware",
		});
		expect(candidates[1]).toEqual({
			codec: "avc1.640034",
			hardwareAcceleration: "prefer-hardware",
		});
		expect(candidates).toContainEqual({
			codec: "avc1.640033",
			hardwareAcceleration: "prefer-software",
		});
		expect(
			candidates.findIndex((candidate) => {
				return (
					candidate.codec === "avc1.640033" &&
					candidate.hardwareAcceleration === "prefer-software"
				);
			}),
		).toBeGreaterThan(
			candidates.findIndex((candidate) => {
				return (
					candidate.codec === "avc1.42001f" &&
					candidate.hardwareAcceleration === "prefer-hardware"
				);
			}),
		);
	});

	it("preserves a preferred hardware path at the front of the list", () => {
		const candidates = getOrderedSupportedMp4EncoderCandidates({
			codec: "avc1.640033",
			preferredEncoderPath: {
				codec: "avc1.4d401f",
				hardwareAcceleration: "prefer-hardware",
			},
		});

		expect(candidates[0]).toEqual({
			codec: "avc1.4d401f",
			hardwareAcceleration: "prefer-hardware",
		});
	});
});

describe("high-resolution MP4 support", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("keeps the requested dimensions by trying software after a stalled hardware probe", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(async (config: VideoEncoderConfig) => {
			if (config.hardwareAcceleration === "prefer-hardware")
				return new Promise<never>(() => {});
			return { supported: true, config };
		});
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const options = {
			width: 1920,
			height: 1008,
			frameRate: 30,
			getBitrate: () => 8_000_000,
		};
		const result = probeSupportedMp4Dimensions(options);
		await vi.advanceTimersByTimeAsync(8_000);
		await expect(result).resolves.toMatchObject({
			width: 1920,
			height: 1008,
			capped: false,
			encoderPath: {
				hardwareAcceleration: "prefer-software",
				hardwareProbeTimedOut: true,
			},
		});
		expect(probe).toHaveBeenCalledTimes(2);

		// A later export can use hardware once the driver responds again.
		probe.mockImplementation(async (config) => ({ supported: true, config }));
		await expect(probeSupportedMp4Dimensions(options)).resolves.toMatchObject({
			encoderPath: { hardwareAcceleration: "prefer-hardware" },
		});
		expect(probe).toHaveBeenCalledTimes(3);
		expect(probe.mock.lastCall?.[0].hardwareAcceleration).toBe("prefer-hardware");
	});

	it("reports a software timeout instead of searching smaller dimensions", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(() => new Promise<never>(() => {}));
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const result = probeSupportedMp4Dimensions({
			width: 1920,
			height: 1080,
			frameRate: 30,
			getBitrate: () => 8_000_000,
		});
		const failure = expect(result).rejects.toMatchObject({
			name: "TimeoutError",
			message: expect.stringContaining("prefer-software"),
		});
		await vi.advanceTimersByTimeAsync(16_000);
		await failure;
		expect(probe).toHaveBeenCalledTimes(2);
	});

	it("searches smaller software-supported sizes after a full-size hardware timeout", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(async (config: VideoEncoderConfig) => {
			if (config.hardwareAcceleration === "prefer-hardware")
				return new Promise<never>(() => {});
			return { supported: config.width <= 1920, config };
		});
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const result = probeSupportedMp4Dimensions({
			width: 3840,
			height: 2144,
			frameRate: 30,
			getBitrate: () => 12_000_000,
		});
		await vi.advanceTimersByTimeAsync(8_000);
		await expect(result).resolves.toMatchObject({
			width: 1920,
			height: 1072,
			capped: true,
			encoderPath: { hardwareAcceleration: "prefer-software", hardwareProbeTimedOut: true },
		});
		const hardwareProbes = probe.mock.calls.filter(
			([config]) => config.hardwareAcceleration === "prefer-hardware",
		);
		expect(hardwareProbes).toHaveLength(1);
		expect(hardwareProbes[0][0].width).toBe(3840);
	});

	it("reports the original hardware timeout if software cannot encode any size", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(async (config: VideoEncoderConfig) => {
			if (config.hardwareAcceleration === "prefer-hardware")
				return new Promise<never>(() => {});
			return { supported: false, config };
		});
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const result = probeSupportedMp4Dimensions({
			width: 1920,
			height: 1096,
			frameRate: 30,
			getBitrate: () => 8_000_000,
		});
		const failure = expect(result).rejects.toMatchObject({
			name: "TimeoutError",
			message: `Video encoder support check timed out (avc1.640033, prefer-hardware)`,
		});
		await vi.advanceTimersByTimeAsync(8_000);
		await failure;
		expect(probe.mock.calls.some(([config]) => config.width < 1920)).toBe(true);
		expect(
			probe.mock.calls.filter(
				([config]) => config.hardwareAcceleration === "prefer-hardware",
			),
		).toHaveLength(1);
	});

	it("does not restart a stalled hardware check at each candidate size", async () => {
		vi.useFakeTimers();
		const probe = vi.fn(async (config: VideoEncoderConfig) => {
			if (config.width === 3500) return { supported: false, config };
			if (config.hardwareAcceleration === "prefer-hardware")
				return new Promise<never>(() => {});
			return { supported: config.width <= 1800, config };
		});
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const result = probeSupportedMp4Dimensions({
			width: 3500,
			height: 1968,
			frameRate: 30,
			getBitrate: () => 11_000_000,
		});
		await vi.advanceTimersByTimeAsync(8_000);
		await expect(result).resolves.toMatchObject({
			width: 1798,
			capped: true,
			encoderPath: { hardwareAcceleration: "prefer-software", hardwareProbeTimedOut: true },
		});
		const scaledHardwareProbes = probe.mock.calls.filter(
			([config]) => config.width < 3500 && config.hardwareAcceleration === "prefer-hardware",
		);
		expect(scaledHardwareProbes).toHaveLength(1);
	});

	it("tries level 5.2 at 4K/60 before reducing the source dimensions", async () => {
		const probe = vi.fn(async (config: VideoEncoderConfig) => ({
			supported: config.codec === "avc1.640034",
			config,
		}));
		vi.stubGlobal("VideoEncoder", { isConfigSupported: probe });
		const result = await probeSupportedMp4Dimensions({
			width: 3840,
			height: 2160,
			frameRate: 60,
			getBitrate: () => 149_299_200,
		});
		expect(result).toMatchObject({
			width: 3840,
			height: 2160,
			capped: false,
			encoderPath: { codec: "avc1.640034", hardwareAcceleration: "prefer-hardware" },
		});
		expect(
			probe.mock.calls.every(([config]) => config.width === 3840 && config.height === 2160),
		).toBe(true);
	});
	it("continues through rejected codec probes and preserves portrait originals", async () => {
		vi.stubGlobal("VideoEncoder", {
			isConfigSupported: async (config: VideoEncoderConfig) => {
				if (config.codec !== "avc1.640034")
					throw new TypeError("Unsupported codec profile");
				return { supported: true, config };
			},
		});
		expect(
			await probeSupportedMp4Dimensions({
				width: 2160,
				height: 3840,
				frameRate: 60,
				getBitrate: () => 149_299_200,
			}),
		).toMatchObject({ width: 2160, height: 3840, capped: false });
	});
	it("still scales down when no encoder supports the original dimensions", async () => {
		vi.stubGlobal("VideoEncoder", {
			isConfigSupported: async (config: VideoEncoderConfig) => ({
				supported: config.width <= 1920 && config.height <= 1080,
				config,
			}),
		});
		const result = await probeSupportedMp4Dimensions({
			width: 5120,
			height: 2880,
			frameRate: 60,
			getBitrate: () => 100_000_000,
		});
		expect(result.encoderPath).not.toBeNull();
		expect(result.capped).toBe(true);
		expect(result.width).toBeLessThanOrEqual(1920);
		expect(result.height).toBeLessThanOrEqual(1080);
	});
});
