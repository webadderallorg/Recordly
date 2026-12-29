import { expect, type Page } from "@playwright/test";

export async function openHud(page: Page) {
	await page.goto("/?windowType=hud-overlay");
	await expect(page.getByRole("group", { name: "Recording setup", exact: true })).toBeVisible();
	// The bar grows into its new width. Measurements need it at rest.
	await expect
		.poll(() =>
			page
				.locator("[data-recording-state]")
				.evaluate(
					(bar) =>
						bar
							.getAnimations({ subtree: true })
							.filter(({ playState }) => playState === "running").length,
				),
		)
		.toBe(0);
}
