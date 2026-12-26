import { expect, test } from "@playwright/test";
import { appendSequenceCursor } from "../../electron/ipc/recording/sequenceCursor";
import type { CursorTelemetryPoint } from "../../electron/ipc/types";

test("preview and canvas export hide the cursor across an imported clip in both directions", async ({
	page,
}) => {
	const size = { width: 400, height: 200 };
	const samples: CursorTelemetryPoint[] = [];
	appendSequenceCursor(samples, [{ timeMs: 100, cx: 0.25, cy: 0.5 }], size, size, 0, 1000);
	// The plain MP4 between the two recordings has no pointer samples.
	appendSequenceCursor(samples, [{ timeMs: 100, cx: 0.75, cy: 0.5 }], size, size, 2000, 3000);
	await page.route("**/imported-cursor.html", (route) =>
		route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
	);
	await page.goto("/imported-cursor.html");
	const frames = await page.evaluate(
		async ({ samples, size }) => {
			const renderer = await import(
				"/src/components/video-editor/videoPlayback/cursorRenderer.ts"
			);
			const { Application } = await import("/tests/ui/pixiAudit.ts");
			await renderer.preloadCursorAssets();
			const app = new Application();
			await app.init({ ...size, backgroundAlpha: 0, resolution: 1 });
			const config = {
				...renderer.DEFAULT_CURSOR_CONFIG,
				style: "dot",
				idleHide: { ...renderer.DEFAULT_CURSOR_CONFIG.idleHide, enabled: false },
			};
			const overlay = new renderer.PixiCursorOverlay(config);
			app.stage.addChild(overlay.container);
			const state = new renderer.SmoothedCursorState(config);
			const viewport = { x: 0, y: 0, ...size };
			const canvas = Object.assign(document.createElement("canvas"), size);
			const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
			const visible = () =>
				ctx
					.getImageData(0, 0, size.width, size.height)
					.data.some((v, i) => i % 4 === 3 && v > 0);
			const results = [];
			for (const time of [900, 999, 1000, 1500, 1999, 2000, 2100, 1999, 1000, 999]) {
				overlay.update(samples, time, viewport, true, true);
				app.render();
				ctx.clearRect(0, 0, size.width, size.height);
				ctx.drawImage(app.canvas, 0, 0);
				const preview = visible();
				ctx.clearRect(0, 0, size.width, size.height);
				renderer.drawCursorOnCanvas(ctx, samples, time, viewport, state, config);
				results.push({ time, preview, exported: visible() });
			}
			overlay.destroy();
			app.destroy(true);
			return results;
		},
		{ samples, size },
	);
	for (const { time, preview, exported } of frames) {
		const expected = time < 1000 || time >= 2000;
		expect({ preview, exported }, `cursor at ${time}ms`).toEqual({
			preview: expected,
			exported: expected,
		});
	}
});
