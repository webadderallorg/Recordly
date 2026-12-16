import { expect, type Locator, test } from "@playwright/test";

async function thumbnailPixel(thumbnail: Locator) {
	return thumbnail.evaluate(async (element: HTMLImageElement) => {
		await element.decode();
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const context = canvas.getContext("2d")!;
		context.drawImage(element, 0, 0, 1, 1);
		return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
	});
}

test("proxy thumbnails skip a black opening and reuse cached filmstrip frames on hover", async ({
	page,
}) => {
	// Mount the real menu, metadata hook and decoder without preparing an actual proxy.
	await page.addInitScript(() => {
		const seeks: { url: string; time: number }[] = [];
		window.getThumbnailSeeks = () => [...seeks];
		const currentTime = Object.getOwnPropertyDescriptor(
			HTMLMediaElement.prototype,
			"currentTime",
		)!;
		Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
			...currentTime,
			set(time) {
				if (!this.isConnected && this.src.includes("proxy-black-intro"))
					seeks.push({ url: this.src, time });
				currentTime.set!.call(this, time);
			},
		});
	});

	await page.goto("/tests/ui/fixtures/proxy-thumbnails.html");
	const trigger = page.getByRole("button", { name: "Proxy", exact: true });
	const filmstrip = page.getByTestId("clip-filmstrip").locator("img");
	await expect(trigger).toBeEnabled();
	const cachedFrames = await filmstrip.evaluateAll((images) =>
		images.map((image) => (image as HTMLImageElement).src),
	);
	const initialSeeks = await page.evaluate(() => window.getThumbnailSeeks());
	const dialog = page.getByRole("dialog", { name: "Proxy" });
	await trigger.click();
	const main = dialog.locator("li").filter({ hasText: "Main video" }).locator("img");
	const webcam = dialog.locator("li").filter({ hasText: "Webcam" }).locator("img");
	await expect(webcam).toBeVisible();

	// Main poster comes from the already-warm timeline. Webcam is cold, and decodes once at 2s.
	const poster = (await main.getAttribute("src"))!;
	expect(cachedFrames).toContain(poster);
	expect((await thumbnailPixel(main))[1]).toBeGreaterThan(100);
	const [red, green, blue] = await thumbnailPixel(webcam);
	expect(green).toBeGreaterThan(100);
	expect(red + blue).toBeLessThan(30);
	const expectedSeeks = [
		...initialSeeks,
		{ url: expect.stringMatching(/proxy-black-intro\.webm\?camera$/), time: 2 },
	];
	expect(await page.evaluate(() => window.getThumbnailSeeks())).toEqual(expectedSeeks);

	// Moving over a cached thumbnail changes its image but never seeks a video.
	await main.hover({ position: { x: 52, y: 10 } });
	await expect(main).not.toHaveAttribute("src", poster);
	expect((await thumbnailPixel(main))[2]).toBeGreaterThan(100);
	await dialog.getByText("Main video", { exact: true }).hover();
	await expect(main).toHaveAttribute("src", poster);
	expect(await page.evaluate(() => window.getThumbnailSeeks())).toEqual(expectedSeeks);

	await page.emulateMedia({ reducedMotion: "reduce" });
	await main.hover({ position: { x: 52, y: 10 } });
	await expect(main).toHaveAttribute("src", poster);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await trigger.click();
	await expect(webcam).toBeVisible();
	expect(await page.evaluate(() => window.getThumbnailSeeks())).toEqual(expectedSeeks);
});

declare global {
	interface Window {
		getThumbnailSeeks(): { url: string; time: number }[];
	}
}
