import { expect, test } from "@playwright/test";
import type { renderFrameStyles } from "./frame-style-export";

test("both exporters draw each frame style around the video", async ({ page }, testInfo) => {
	test.setTimeout(60000);
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await page.goto("/tests/ui/frame-style-export.html");
	const results = await page.evaluate(() =>
		(window as unknown as { renderFrameStyles: typeof renderFrameStyles }).renderFrameStyles(),
	);
	await page.screenshot({ path: testInfo.outputPath("frame-styles.png"), fullPage: true });
	expect(errors).toEqual([]);

	const wallpaper = [59, 110, 165, 255];
	const byStyle = Object.fromEntries(results.map((result) => [result.frameStyle, result]));
	for (const result of results) {
		expect(result.exporterDifference, result.frameStyle).toBeLessThanOrEqual(3);
		expect(result.wallpaper, result.frameStyle).toEqual([wallpaper, wallpaper]);
	}
	expect(byStyle.default.near).toEqual([wallpaper, wallpaper]);
	expect(byStyle.default.outline).toEqual([wallpaper, wallpaper]);
	for (const [red] of byStyle["glass-light"].near) expect(red).toBeGreaterThan(100);
	for (const [red] of byStyle["glass-dark"].near) expect(red).toBeLessThan(50);
	expect(byStyle.outline.near, "the outline leaves a gap").toEqual([wallpaper, wallpaper]);
	for (const [red] of byStyle.outline.outline) expect(red).toBeGreaterThan(140);
	expect(byStyle.border.near).toEqual([
		[255, 255, 255, 255],
		[255, 255, 255, 255],
	]);
	expect(byStyle["border-dark"].near).toEqual([
		[24, 24, 27, 255],
		[24, 24, 27, 255],
	]);
});
