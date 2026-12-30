import { beforeEach, describe, expect, it, vi } from "vitest";

const registry = vi.hoisted(() => ({
	preloadCursorAssets: vi.fn(),
	hasCursorStyleLoadFailure: vi.fn(),
}));
vi.mock("@/components/video-editor/videoPlayback/cursorAssetRegistry", () => registry);
vi.mock("../feedback/exportDiagnostics", () => ({ recordExportDiagnostic: vi.fn() }));

import { prepareExportCursorAssets } from "./exportCursorAssets";

const telemetry = [{ timeMs: 0, cx: 0.5, cy: 0.5 }];

beforeEach(() => {
	registry.preloadCursorAssets.mockReset().mockResolvedValue(undefined);
	registry.hasCursorStyleLoadFailure.mockReset().mockReturnValue(false);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("prepareExportCursorAssets", () => {
	it("skips cursor rasterization entirely for thumbnails and exports without samples", async () => {
		await expect(prepareExportCursorAssets({})).resolves.toBe(false);
		await expect(prepareExportCursorAssets({ cursorTelemetry: [] })).resolves.toBe(false);
		expect(registry.preloadCursorAssets).not.toHaveBeenCalled();
	});

	it("keeps click effects available for recordings with a hidden cursor", async () => {
		await expect(
			prepareExportCursorAssets({ showCursor: false, cursorTelemetry: telemetry }),
		).resolves.toBe(true);
		expect(registry.preloadCursorAssets).toHaveBeenCalledOnce();
	});

	it("draws the cursor without reporting anything when every image loaded", async () => {
		const onDiagnostic = vi.fn();
		await expect(
			prepareExportCursorAssets({ cursorTelemetry: telemetry, onDiagnostic }),
		).resolves.toBe(true);
		expect(onDiagnostic).not.toHaveBeenCalled();
	});

	it("reports a missing cursor when no cursor could be loaded", async () => {
		registry.preloadCursorAssets.mockRejectedValue(new Error("no arrow"));
		const onDiagnostic = vi.fn();
		await expect(
			prepareExportCursorAssets({ cursorTelemetry: telemetry, onDiagnostic }),
		).resolves.toBe(false);
		expect(onDiagnostic).toHaveBeenCalledExactlyOnceWith("renderer-layer-omitted", {
			asset: "cursor",
		});
	});

	it("reports a stand-in when the chosen style had an image fail", async () => {
		registry.hasCursorStyleLoadFailure.mockImplementation((style) => style === "macos");
		const onDiagnostic = vi.fn();
		await expect(
			prepareExportCursorAssets({
				cursorStyle: "macos",
				cursorTelemetry: telemetry,
				onDiagnostic,
			}),
		).resolves.toBe(true);
		expect(onDiagnostic).toHaveBeenCalledExactlyOnceWith("renderer-layer-substituted", {
			asset: "cursor",
		});
	});

	it("checks the default Tahoe style when the export names none", async () => {
		const onDiagnostic = vi.fn();
		await prepareExportCursorAssets({ cursorTelemetry: telemetry, onDiagnostic });
		expect(registry.hasCursorStyleLoadFailure).toHaveBeenCalledWith("tahoe");
	});

	it("skips cursor loading when the recording has no cursor data", async () => {
		const onDiagnostic = vi.fn();
		await expect(
			prepareExportCursorAssets({ cursorTelemetry: [], onDiagnostic }),
		).resolves.toBe(false);
		expect(registry.preloadCursorAssets).not.toHaveBeenCalled();
		expect(onDiagnostic).not.toHaveBeenCalled();
	});

	it("keeps the click overlay available when the pointer itself is hidden", async () => {
		const onDiagnostic = vi.fn();
		await expect(
			prepareExportCursorAssets({
				showCursor: false,
				cursorTelemetry: telemetry,
				onDiagnostic,
			}),
		).resolves.toBe(true);
		expect(registry.preloadCursorAssets).toHaveBeenCalledOnce();
		expect(onDiagnostic).not.toHaveBeenCalled();
	});
});
