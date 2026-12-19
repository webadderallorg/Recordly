import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("timeline actions use saved shortcuts and share history with the toolbar", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getPlatform = async () => "darwin";
		window.electronAPI.getShortcuts = async () => ({
			deleteSelected: { key: "k", ctrl: true },
		});
	});
	await page.goto("/?windowType=editor");
	const zooms = page.locator('[data-variant="zoom"]');
	const menu = page.getByRole("menu", { name: "Timeline actions", exact: true });

	await page.getByRole("button", { name: "Add Zoom (Z)", exact: true }).click();
	await expect(zooms).toHaveCount(1);
	await zooms.click({ button: "right" });
	const remove = menu.getByRole("menuitem", { name: /Delete Selected/ });
	await expect(remove).toContainText("⌘ + K");
	await remove.click();
	await expect(zooms).toHaveCount(0);
	await expect(menu).toBeHidden();

	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(zooms).toHaveCount(1);
	const timeline = page.getByTestId("timeline-scroll");
	await timeline.focus();
	await page.keyboard.press("Shift+F10");
	await menu.getByRole("menuitem", { name: /Redo/ }).click();
	await expect(zooms).toHaveCount(0);
	await page.keyboard.press("Meta+z");
	await expect(zooms).toHaveCount(1);
	await zooms.click();
	await page.keyboard.press("Meta+k");
	await expect(zooms).toHaveCount(0);
});
