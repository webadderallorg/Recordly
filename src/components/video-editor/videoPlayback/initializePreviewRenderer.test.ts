import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializePixiRenderer } from "./initializePreviewRenderer";

const mocks = vi.hoisted(() => ({
	init: vi.fn(),
	destroy: vi.fn(),
	webgl: vi.fn(() => true),
}));
vi.mock("pixi.js", () => ({
	Application: class {},
	isWebGLSupported: mocks.webgl,
}));
vi.mock("@/lib/pixiApplicationLifecycle", () => ({
	initializePixiApplicationWithTimeout: mocks.init,
	destroyPixiApplication: mocks.destroy,
}));

const container = { clientWidth: 800, clientHeight: 600 } as HTMLDivElement;

beforeEach(() => {
	vi.stubGlobal("window", { devicePixelRatio: 2 });
	vi.stubGlobal("navigator", {});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

it("opens the preview on drivers that refuse antialiased WebGL contexts", async () => {
	mocks.init.mockImplementation(async (_, options) => {
		if (options.antialias) throw new Error("Context creation failed");
	});
	const app = await initializePixiRenderer(container);
	expect(mocks.init).toHaveBeenCalledTimes(2);
	const [[failed], [retry, options]] = mocks.init.mock.calls;
	expect(mocks.destroy).toHaveBeenCalledWith(failed, expect.any(String));
	expect(app).toBe(retry);
	expect(app).not.toBe(failed);
	expect(options).toMatchObject({ preference: "webgl", antialias: false, resolution: 2 });
});

it("uses WebGPU once when Pixi cannot create WebGL contexts", async () => {
	vi.stubGlobal("navigator", { gpu: {} });
	mocks.webgl.mockReturnValue(false);
	await initializePixiRenderer(container);
	expect(mocks.init).toHaveBeenCalledTimes(1);
	expect(mocks.init.mock.calls[0][1]).toMatchObject({ preference: "webgpu", antialias: true });
});

it("keeps WebGPU available after both WebGL modes fail", async () => {
	vi.stubGlobal("navigator", { gpu: {} });
	mocks.init.mockImplementation(async (_, options) => {
		if (options.preference === "webgl") throw new Error("WebGL unavailable");
	});
	await initializePixiRenderer(container);
	expect(mocks.destroy).toHaveBeenCalledTimes(2);
	expect(mocks.init.mock.calls[2][1].preference).toBe("webgpu");
});

it("does not spend another WebGL timeout when the first attempt stalls", async () => {
	vi.stubGlobal("navigator", { gpu: {} });
	let now = 0;
	vi.stubGlobal("performance", { now: () => now });
	mocks.init.mockImplementationOnce(async (_, __, timeout) => {
		now += timeout;
		throw new Error("Timed out");
	});
	await initializePixiRenderer(container);
	expect(mocks.init).toHaveBeenCalledTimes(2);
	expect(mocks.init.mock.calls[1][1].preference).toBe("webgpu");
});

it("reports both unavailable backends without creating a doomed app", async () => {
	mocks.webgl.mockReturnValue(false);
	await expect(initializePixiRenderer(container)).rejects.toThrow(/webgl: .*webgpu:/);
	expect(mocks.init).not.toHaveBeenCalled();
});
