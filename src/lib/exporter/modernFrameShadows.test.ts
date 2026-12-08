import type { Container } from "pixi.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VIDEO_SHADOW_LAYER_PROFILES } from "./shadowProfile";

const { textureFromMock } = vi.hoisted(() => ({
	textureFromMock: vi.fn((canvas: { width: number; height: number }) => ({
		source: { resource: canvas, update: vi.fn() },
		destroy: vi.fn(),
	})),
}));

vi.mock("pixi.js", () => ({
	Container: class {
		visible = true;
		alpha = 1;
		children: unknown[] = [];
		addChild = vi.fn((child: unknown) => {
			this.children.push(child);
			return child;
		});
	},
	Sprite: class {
		scale = {
			x: 1,
			y: 1,
			set: vi.fn((x: number, y = x) => {
				this.scale.x = x;
				this.scale.y = y;
			}),
		};
		position = {
			x: 0,
			y: 0,
			set: vi.fn((x: number, y: number) => {
				this.position.x = x;
				this.position.y = y;
			}),
		};
		texture: unknown;

		constructor(texture: unknown) {
			this.texture = texture;
		}
	},
	Texture: {
		from: textureFromMock,
	},
}));

import { FrameShadows } from "./modernFrameShadows";

function createCanvasMock() {
	const appliedFilters: string[] = [];
	let currentFilter = "none";
	const context = {
		clearRect: vi.fn(),
		save: vi.fn(),
		restore: vi.fn(),
		scale: vi.fn(),
		beginPath: vi.fn(),
		moveTo: vi.fn(),
		lineTo: vi.fn(),
		bezierCurveTo: vi.fn(),
		quadraticCurveTo: vi.fn(),
		arcTo: vi.fn(),
		closePath: vi.fn(),
		fill: vi.fn(() => {
			appliedFilters.push(currentFilter);
		}),
		get filter() {
			return currentFilter;
		},
		set filter(value: string) {
			currentFilter = value;
		},
		fillStyle: "",
		imageSmoothingEnabled: true,
		imageSmoothingQuality: "high",
	};

	return {
		width: 0,
		height: 0,
		getContext: vi.fn(() => context),
		context,
		appliedFilters,
	};
}

describe("FrameShadows", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(globalThis, {
			document: {
				createElement: vi.fn(() => createCanvasMock()),
			},
		});
	});

	it("composites static shadow profiles into a single canvas layer", () => {
		const shadows = new FrameShadows({
			config: {
				width: 1920,
				height: 1080,
				showShadow: true,
				shadowIntensity: 0.7,
			} as never,
		});
		const parent = { addChild: vi.fn() } as unknown as Container;

		shadows.videoShadowLayers = shadows.createShadowLayers(parent, VIDEO_SHADOW_LAYER_PROFILES);
		expect(shadows.videoShadowLayers).toHaveLength(1);

		shadows.updateVideoShadowLayout({
			maskX: 80,
			maskY: 80,
			maskWidth: 1760,
			maskHeight: 920,
			maskRadius: 16,
		});

		const [layer] = shadows.videoShadowLayers;
		expect(layer.container.visible).toBe(true);
		expect(layer.sprite).toBeTruthy();
		expect(layer.sprite?.scale.set).toHaveBeenCalledWith(2);
		expect(layer.canvas?.getContext).toHaveBeenCalledTimes(1);
		expect(textureFromMock).toHaveBeenCalledTimes(1);
		const ctx = layer.canvas?.getContext("2d") as unknown as { fill: ReturnType<typeof vi.fn> };
		expect(ctx.fill).toHaveBeenCalledTimes(VIDEO_SHADOW_LAYER_PROFILES.length);
		const appliedFilters = (layer.canvas as unknown as { appliedFilters: string[] })
			.appliedFilters;
		// Verify bitmap filter radius scales by rasterScale (0.5x) when sprite scales 2x back to scene coordinates.
		expect(appliedFilters).toEqual(["blur(58.8px)", "blur(6.3px)"]);
	});

	it("skips shadow rasterization when a sharp full-bleed video occludes it, then rasterizes lazily if uncovered", () => {
		const shadows = new FrameShadows({
			config: {
				width: 1920,
				height: 1080,
				showShadow: true,
				shadowIntensity: 0.7,
			} as never,
		});
		const parent = { addChild: vi.fn() } as unknown as Container;
		shadows.videoShadowLayers = shadows.createShadowLayers(parent, VIDEO_SHADOW_LAYER_PROFILES);

		shadows.updateVideoShadowLayout({
			maskX: 0,
			maskY: 0,
			maskWidth: 1920,
			maskHeight: 1080,
			maskRadius: 0,
		});

		const [layer] = shadows.videoShadowLayers;
		expect(layer.container.visible).toBe(false);
		expect(layer.canvas).toBeNull();
		expect(textureFromMock).not.toHaveBeenCalled();

		// Zooming in keeps the shadow completely occluded and hidden.
		shadows.updateVideoShadowVisibility({ appliedScale: 1.5, x: -200, y: -150 });
		expect(layer.container.visible).toBe(false);
		expect(layer.canvas).toBeNull();

		// Slight spring undershoot uncovers the stage edge and lazily rasterizes the composite shadow.
		shadows.updateVideoShadowVisibility({ appliedScale: 0.98, x: 10, y: 10 });
		expect(layer.container.visible).toBe(true);
		expect(layer.canvas).toBeTruthy();
		expect(textureFromMock).toHaveBeenCalledTimes(1);
	});

	it("keeps sharp zero-blur shadows at native 1x resolution", () => {
		const shadows = new FrameShadows({
			config: {
				width: 1920,
				height: 1080,
				showShadow: true,
				shadowIntensity: 0.7,
			} as never,
		});
		const parent = { addChild: vi.fn() } as unknown as Container;

		shadows.videoShadowLayers = shadows.createShadowLayers(parent, [
			{ offsetScale: 8, alphaScale: 0.3, blurScale: 0 },
		]);
		shadows.updateVideoShadowLayout({
			maskX: 80,
			maskY: 80,
			maskWidth: 1760,
			maskHeight: 920,
			maskRadius: 12,
		});

		const [layer] = shadows.videoShadowLayers;
		expect(layer.sprite?.scale.set).toHaveBeenCalledWith(1);
	});
});
