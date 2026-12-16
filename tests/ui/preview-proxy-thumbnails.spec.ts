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

test("proxy thumbnails cycle at rest on hover and only sample on intent when cold", async ({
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
				if (!this.isConnected && this.src.includes("proxy-black-intro")) {
					seeks.push({ url: this.src, time });
					// Leave with a real pending seek; if not aborted, it holds the shared queue.
					if (window.blockThumbnailSeeks && this.src.endsWith("?camera")) return;
				}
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

	// The warm thumbnail loops through its cached images with a stationary pointer.
	await main.hover();
	await expect(main).toHaveAttribute("src", cachedFrames[3]);
	await expect(main).toHaveAttribute("src", cachedFrames[1]);
	await dialog.getByText("Main video", { exact: true }).hover();
	await expect(main).toHaveAttribute("src", poster);
	expect(await page.evaluate(() => window.getThumbnailSeeks())).toEqual(expectedSeeks);

	const webcamPoster = (await webcam.getAttribute("src"))!;
	const seekCount = () => page.evaluate(() => window.getThumbnailSeeks().length);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await webcam.hover();
	await expect(webcam).toHaveAttribute("src", webcamPoster);
	// A dwell longer than hover intent and a frame step must not decode anything.
	await page.waitForTimeout(500);
	expect(await seekCount()).toBe(expectedSeeks.length);

	const webcamLabel = dialog.getByText("Webcam", { exact: true });
	await webcamLabel.hover();
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.evaluate(() => {
		window.blockThumbnailSeeks = true;
	});
	await webcam.hover();
	await expect.poll(seekCount).toBe(expectedSeeks.length + 1);
	await webcamLabel.hover();
	await expect(webcam).toHaveAttribute("src", webcamPoster);
	await page.evaluate(() => {
		window.blockThumbnailSeeks = false;
	});

	// Re-entry must not wait for the canceled seek to hit its eight-second timeout.
	await webcam.hover();
	await expect(webcam).not.toHaveAttribute("src", webcamPoster, { timeout: 4000 });
	await expect(webcam).toHaveAttribute("src", webcamPoster, { timeout: 2000 });
	const completedSeeks = await seekCount();
	// One abandoned seek + four samples; the 50% poster is already cached.
	expect(completedSeeks).toBe(expectedSeeks.length + 5);
	await webcamLabel.hover();
	await expect(webcam).toHaveAttribute("src", webcamPoster);
	await webcam.hover();
	await expect(webcam).not.toHaveAttribute("src", webcamPoster);
	expect(await seekCount()).toBe(completedSeeks);

	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await trigger.click();
	await expect(webcam).toHaveAttribute("src", webcamPoster);
	expect(await seekCount()).toBe(completedSeeks);
});

declare global {
	interface Window {
		blockThumbnailSeeks?: boolean;
		getThumbnailSeeks(): { url: string; time: number }[];
	}
}
