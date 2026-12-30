import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";
import { openHud } from "./hud";

test.beforeEach(({ page }) => installDesktopBridge(page));

test("the open source launcher is just the recording bar", async ({ page }) => {
	await openHud(page);
	await expect(page.locator("[data-hud-surface]")).toHaveCount(1);
	await expect(page.getByRole("textbox")).toHaveCount(0);
	await expect(page.getByText("AI", { exact: false })).toHaveCount(0);
	if (process.env.HUD_SHOT) await page.screenshot({ path: process.env.HUD_SHOT });
});

test("the recording bar skydives in", async ({ page }) => {
	await page.addInitScript(() => {
		addEventListener("DOMContentLoaded", () => {
			window.electronAPI.onHudOverlayShown = (callback) => {
				const shown = () => callback({ left: 1300, top: 1005, width: 30, height: 42 });
				addEventListener("test-shown", shown);
				return () => removeEventListener("test-shown", shown);
			};
		});
	});
	await page.goto("/?windowType=hud-overlay");
	const bar = page.locator("[data-recording-state]");
	await expect(bar).toHaveAttribute("data-skydive", "waiting");
	await page.evaluate(() => dispatchEvent(new Event("test-shown")));
	await expect(bar).toHaveAttribute("data-skydive", "flying");
	// It sets off from the Dock icon, well to the right of where it lands.
	const shell = (await page.locator('[class*="_shell_"]').boundingBox())!;
	expect(shell.x + shell.width / 2).toBeGreaterThan(730);
	await expect(bar).not.toHaveAttribute("data-skydive");
});

test("Escape hides the launcher, but closes an open menu first", async ({ page }) => {
	await page.addInitScript(() =>
		addEventListener("DOMContentLoaded", () => {
			window.electronAPI.hudOverlayHide = () => {
				const { dataset } = document.documentElement;
				dataset.hides = String(Number(dataset.hides ?? 0) + 1);
			};
		}),
	);
	await openHud(page);
	await page.getByRole("button", { name: "Countdown delay" }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(page.locator("html")).not.toHaveAttribute("data-hides");
	await page.keyboard.press("Escape");
	await expect(page.locator("html")).toHaveAttribute("data-hides", "1");
});
