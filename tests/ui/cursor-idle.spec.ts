import { expect, test } from "@playwright/test";

const idleTransitions = [
	{ name: "Touch collapse", style: "dot", reduceIdleMotion: false },
	{ name: "Touch reduced-motion fade", style: "dot", reduceIdleMotion: true },
	{ name: "Figma fade", style: "figma", reduceIdleMotion: false },
] as const;

for (const { name, style, reduceIdleMotion } of idleTransitions) {
	test(`${name} matches preview and canvas rendering`, async ({ page }) => {
		await page.route("**/cursor-idle-audit.html", (route) =>
			route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
		);
		await page.goto("/cursor-idle-audit.html");
		const frames = await page.evaluate(
			async ({ style, reduceIdleMotion }) => {
				const renderer = await import(
					"/src/components/video-editor/videoPlayback/cursorRenderer.ts"
				);
				await renderer.preloadCursorAssets();
				const { Application } = await import("/tests/ui/pixiAudit.ts");
				const app = new Application();
				await app.init({ width: 400, height: 200, backgroundAlpha: 0, resolution: 1 });
				const config = {
					...renderer.DEFAULT_CURSOR_CONFIG,
					style,
					reduceIdleMotion,
					dotRadius: 100,
				};
				const samples = [
					{ timeMs: 0, cx: 0.5, cy: 0.5 },
					{ timeMs: 3000, cx: 0.5, cy: 0.5 },
					{ timeMs: 3100, cx: 0.8, cy: 0.5 },
				];
				const viewport = { x: 0, y: 0, width: 400, height: 200 };
				const overlay = new renderer.PixiCursorOverlay(config);
				app.stage.addChild(overlay.container);
				const measure = (canvas: HTMLCanvasElement) => {
					const copy = document.createElement("canvas");
					copy.width = 400;
					copy.height = 200;
					const ctx = copy.getContext("2d")!;
					ctx.drawImage(canvas, 0, 0);
					const data = ctx.getImageData(0, 0, 400, 200).data;
					let alphaSum = 0;
					let weightedX = 0;
					let weightedY = 0;
					let top = copy.height;
					let bottom = -1;
					for (let i = 3; i < data.length; i += 4) {
						const alpha = data[i];
						const pixel = (i - 3) / 4;
						const row = Math.floor(pixel / copy.width);
						alphaSum += alpha;
						weightedX += (pixel % copy.width) * alpha;
						weightedY += row * alpha;
						if (alpha < 8) continue;
						top = Math.min(top, row);
						bottom = Math.max(bottom, row);
					}
					return {
						alphaSum,
						height: Math.max(0, bottom - top + 1),
						centerX: alphaSum ? weightedX / alphaSum : null,
						centerY: alphaSum ? weightedY / alphaSum : null,
					};
				};
				const results = [];
				for (const time of [
					0, 250, 500, 650, 800, 2000, 2999, 3000, 3037.5, 3075, 3112.5, 3150, 3275, 3075,
					650,
				]) {
					overlay.update(samples, time, viewport, true, true);
					app.render();
					const canvas = document.createElement("canvas");
					canvas.width = 400;
					canvas.height = 200;
					renderer.drawCursorOnCanvas(
						canvas.getContext("2d")!,
						samples,
						time,
						viewport,
						new renderer.SmoothedCursorState(config),
						config,
					);
					results.push({ time, preview: measure(app.canvas), canvas: measure(canvas) });
				}
				overlay.setIdleHideSettings({ ...config.idleHide, enabled: false });
				overlay.update(samples, 2000, viewport, true, true);
				app.render();
				const disabled = measure(app.canvas);
				overlay.destroy();
				app.destroy(true);
				return { results, disabled };
			},
			{ style, reduceIdleMotion },
		);
		const collapses = style === "dot" && !reduceIdleMotion;
		for (const backend of ["preview", "canvas"] as const) {
			const full = frames.results[0][backend];
			expect(full.alphaSum).toBeGreaterThan(1000);
			for (const frame of frames.results) {
				const { alphaSum, height, centerX, centerY } = frame[backend];
				if ([800, 2000, 2999, 3000].includes(frame.time)) {
					expect(alphaSum).toBe(0);
					continue;
				}
				const revealProgress = Math.min(1, Math.max(0, (frame.time - 3000) / 150));
				const opacity =
					frame.time === 650
						? 0.5
						: frame.time > 3000
							? revealProgress * revealProgress * (3 - 2 * revealProgress)
							: 1;
				// Total opacity also reflects the sprite's area when both dimensions shrink.
				expect(alphaSum / full.alphaSum).toBeCloseTo(collapses ? opacity ** 3 : opacity, 1);
				if (style === "dot" && frame.time === 650) {
					expect(
						Math.abs(height - full.height * (collapses ? 0.5 : 1)),
					).toBeLessThanOrEqual(2);
					expect(Math.abs(centerX! - full.centerX!)).toBeLessThan(1);
					expect(Math.abs(centerY! - full.centerY!)).toBeLessThan(1);
				}
			}
		}
		expect(frames.disabled).toEqual(frames.results[0].preview);
	});
}
