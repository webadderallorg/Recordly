import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("Space toggles editor playback once per press and respects text fields and dialogs", async ({
	page,
}) => {
	test.setTimeout(60000);
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.getByLabel("Loading preview", { exact: true })).toHaveCount(0, {
		timeout: 20000,
	});
	const play = page.getByRole("button", { name: "Play", exact: true });
	const pause = page.getByRole("button", { name: "Pause", exact: true });
	await expect(play).toBeVisible();
	await expect(page.locator('[data-variant="clip"]')).toBeVisible();
	await expect(page.getByLabel("Loading preview", { exact: true })).toHaveCount(0, {
		timeout: 20000,
	});
	const video = page.locator('video[aria-hidden="true"]');
	await expect
		.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState))
		.toBeGreaterThanOrEqual(2);
	// The decoded video can be ready before Pixi creates the playback transport.
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20000 });
	await play.focus();
	await page.keyboard.down("Space");
	await expect(pause).toBeVisible();
	await page.keyboard.up("Space");
	await expect(pause).toBeVisible();
	await page.keyboard.down("Space");
	await expect(play).toBeVisible();
	// Repeated keydowns from holding the key must not toggle again.
	await page.keyboard.down("Space");
	await page.keyboard.down("Space");
	await expect(play).toBeVisible();
	await page.keyboard.up("Space");
	await expect(play).toBeVisible();
	// A fresh press still works immediately, without a debounce delay.
	await page.keyboard.press("Space");
	await expect(pause).toBeVisible();
	await page.keyboard.press("Space");
	await expect(play).toBeVisible();
	await page.getByTestId("timeline-scroll").focus();
	await page.keyboard.press("Space");
	await expect(pause).toBeVisible();
	await page.keyboard.press("Space");
	await expect(play).toBeVisible();

	const blur = page.getByRole("slider", { name: "Blur", exact: true });
	await blur.focus();
	await page.keyboard.press("ArrowRight");
	await expect(blur).toBeFocused();
	await page.keyboard.press("Space");
	await expect(pause).toBeVisible();
	await expect(video).toHaveJSProperty("paused", false);
	await page.keyboard.press("Space");
	await expect(play).toBeVisible();
	await expect(video).toHaveJSProperty("paused", true);

	await page.getByRole("button", { name: "Rename project" }).click();
	const projectName = page.getByRole("textbox", { name: "Project name" });
	await projectName.fill("Space");
	await projectName.press("Space");
	await expect(projectName).toHaveValue("Space ");
	await expect(play).toBeVisible();
	await projectName.press("Escape");

	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	await settings.getByRole("button", { name: "Close", exact: true }).press("Space");
	await expect(settings).toHaveCount(0);
	await expect(play).toBeVisible();
});
