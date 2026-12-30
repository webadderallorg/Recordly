import { beforeEach, expect, it, vi } from "vitest";

const raster = vi.hoisted(() => ({
	createCursorPackAsset: vi.fn(),
	createCursorStyleAsset: vi.fn(),
	createInvertedCursorAsset: vi.fn(),
	createPixelGloveAsset: vi.fn(),
	createRasterizedCursorAsset: vi.fn(),
}));
vi.mock("./cursorAssetRasterization", () => raster);
vi.mock("./cursorRenderConfig", () => ({
	BUILTIN_CURSOR_PACK_SOURCES: {},
	SUPPORTED_CURSOR_KEYS: ["arrow"],
	resolveCursorPackVariant: () => "default",
}));
vi.mock("./uploadedCursorAssets", () => ({
	cursorSetAssets: Object.fromEntries(
		["macos", "tahoe", "windows11", "bee", "catppuccin-pink", "breezex", "pixel-hand"].map(
			(style) => [style, { arrow: { url: `${style}-arrow` } }],
		),
	),
}));

beforeEach(() => {
	vi.resetModules();
	for (const create of Object.values(raster))
		create.mockReset().mockResolvedValue({ texture: {} });
});

it.each([
	"dot",
	"figma",
] as const)("uses the arrow when the %s cursor asset fails", async (style) => {
	const registry = await import("./cursorAssetRegistry");
	raster.createCursorStyleAsset.mockImplementation(async (name) => {
		if (name === style) throw new Error("style did not load");
		return { texture: {} };
	});
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorStyleAsset(style)).toBe(registry.getCursorAsset("arrow"));
});

it("uses another arrow when the Tahoe arrow fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	const arrow = { texture: {} };
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-arrow") throw new Error("Tahoe did not load");
		return arrow;
	});
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorAsset("arrow")).toBe(arrow);
});

it("keeps the fallback arrow when its inverted version fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createInvertedCursorAsset.mockRejectedValueOnce(
		new Error("inverted cursor did not load"),
	);
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getStatefulCursorAsset("tahoe-inverted", "arrow")).toBe(
		registry.getCursorAsset("arrow"),
	);
});

it("retries cursor initialization when no fallback arrow loaded", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockRejectedValue(new Error("cursor did not load"));
	raster.createPixelGloveAsset.mockRejectedValue(new Error("glove did not load"));
	const attempts = await Promise.allSettled([
		registry.preloadCursorAssets(),
		registry.preloadCursorAssets(),
	]);
	const failure = new Error("Failed to initialize the fallback arrow cursor asset");
	expect(attempts).toEqual([
		{ status: "rejected", reason: failure },
		{ status: "rejected", reason: failure },
	]);
	expect(registry.cursorAssetsPromise).toBeNull();
	raster.createRasterizedCursorAsset.mockResolvedValue({ texture: {} });
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorAsset("arrow")).toBeDefined();
	expect(registry.getCursorStyleAsset("dot")).toBeDefined();
});

it("remembers which cursor styles had an image fail to load", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "macos-arrow") throw new Error("macOS did not load");
		return { texture: {} };
	});
	raster.createCursorStyleAsset.mockImplementation(async (name) => {
		if (name === "dot") throw new Error("dot did not load");
		return { texture: {} };
	});
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("macos")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("dot")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(false);
	expect(registry.hasCursorStyleLoadFailure("figma")).toBe(false);
});

it("marks inverted Tahoe as affected when Tahoe itself fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-arrow") throw new Error("Tahoe did not load");
		return { texture: {} };
	});
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("tahoe-inverted")).toBe(true);
});

it("forgets earlier cursor failures when initialization is retried", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockRejectedValue(new Error("cursor did not load"));
	raster.createPixelGloveAsset.mockRejectedValue(new Error("glove did not load"));
	await expect(registry.preloadCursorAssets()).rejects.toThrow();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	raster.createRasterizedCursorAsset.mockResolvedValue({ texture: {} });
	raster.createPixelGloveAsset.mockResolvedValue({ texture: {} });
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(false);
});
