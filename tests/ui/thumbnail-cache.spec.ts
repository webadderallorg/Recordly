import { expect, test } from "@playwright/test";

test("recording rows reuse their previews on remount and invalidate changed recordings", async ({
	page,
}) => {
	test.setTimeout(60000);
	await page.goto("/tests/ui/thumbnail-cache.html");
	const image = page.getByRole("img", { name: "Preview of Clip" });
	await expect(image).toBeVisible({ timeout: 20000 });
	await expect
		.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
		.toBeGreaterThan(0);
	await expect(page.locator("html")).toHaveAttribute("data-requests", "1");
	await page.getByRole("button", { name: "Toggle row" }).click();
	await expect(image).toHaveCount(0);
	await page.getByRole("button", { name: "Toggle row" }).click();
	await expect(image).toBeVisible();
	await expect(page.getByLabel("Loading preview image")).toHaveCount(0);
	await expect(page.locator("html")).toHaveAttribute("data-requests", "1");
	await page.getByRole("button", { name: "Change recording" }).click();
	await expect(page.locator("html")).toHaveAttribute("data-requests", "2");
	await expect(image).toBeVisible();
});

test("bundled thumbnails do not need a native decode or wait for the desktop preview", async ({
	page,
}) => {
	test.setTimeout(60000);
	await page.goto("/tests/ui/thumbnail-cache.html?wallpapers");
	const ready = page
		.getByRole("button", { name: "Windows 11 Bloom", exact: true })
		.locator("img");
	await expect(ready).toHaveAttribute(
		"src",
		/^\/wallpaper-thumbnails\/windows-11-bloom\.webp\?v=/,
		{ timeout: 20000 },
	);
	await expect
		.poll(() => ready.evaluate((element: HTMLImageElement) => element.naturalWidth))
		.toBe(96);
	await expect(page.locator("html")).toHaveAttribute("data-thumbnails", "1");
	await expect(page.locator('.wallpaper-tile img[src^="/wallpaper-thumbnails/"]')).toHaveCount(
		23,
	);
});

test("hidden and video galleries skip thumbnail IPC until the image gallery opens", async ({
	page,
}) => {
	await page.goto("/tests/ui/thumbnail-cache.html?wallpapers&hidden&video");
	const html = page.locator("html");
	await expect(page.getByRole("button", { name: "Show gallery" })).toBeVisible();
	await expect(page.locator(".wallpaper-tile img")).toHaveCount(0);
	await expect(html).not.toHaveAttribute("data-thumbnails");
	await page.getByRole("button", { name: "Show gallery" }).click();
	await expect(page.getByRole("button", { name: "Desktop wallpaper" })).toBeVisible();
	await expect(html).not.toHaveAttribute("data-thumbnails");
	await expect(page.locator(".wallpaper-tile img")).toHaveCount(0);
	await page.getByRole("button", { name: "Images", exact: true }).click();
	await expect(page.locator('.wallpaper-tile img[src^="/wallpaper-thumbnails/"]')).toHaveCount(
		23,
	);
	await expect(html).toHaveAttribute("data-thumbnails", "1");
});

test("only a missing bundled preview falls back to native decoding", async ({ page }) => {
	await page.route("**/wallpaper-thumbnails/windows-11-bloom.webp?*", (route) =>
		route.fulfill({ status: 404 }),
	);
	await page.goto("/tests/ui/thumbnail-cache.html?wallpapers");
	const tile = page.getByRole("button", { name: "Windows 11 Bloom", exact: true });
	await expect(tile.locator("img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
	await expect(page.locator("html")).toHaveAttribute("data-thumbnails", "2");
	await expect(page.locator('.wallpaper-tile img[src^="/wallpaper-thumbnails/"]')).toHaveCount(
		22,
	);
});
