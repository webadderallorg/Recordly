import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("settings anchors account actions below compact navigation", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	await settings.getByRole("tab", { name: "General", exact: true }).click();
	const navigation = settings.locator(".dashboard-settings-navigation");
	const account = navigation.getByRole("button", { name: "Manage account", exact: true }).last();
	await expect(account).toBeVisible();
	await settings.screenshot({ path: test.info().outputPath("settings-sidebar.png") });
	await page.emulateMedia({ colorScheme: "dark" });
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await settings.screenshot({ path: test.info().outputPath("settings-sidebar-dark.png") });
	await page.setViewportSize({ width: 760, height: 720 });
	await expect(account).toBeVisible();
	await settings.getByRole("tab", { name: "General", exact: true }).scrollIntoViewIfNeeded();
	await expect(settings.getByRole("tab", { name: "General", exact: true })).toBeVisible();
	const tabBounds = await settings
		.getByRole("tab", { name: "General", exact: true })
		.boundingBox();
	const nextArrow = navigation.locator(".tabs__list-container__scroll-next:visible");
	if (await nextArrow.count()) {
		const arrowBounds = await nextArrow.boundingBox();
		expect(arrowBounds!.y).toBeGreaterThanOrEqual(tabBounds!.y + tabBounds!.height - 1);
	}
	await settings.screenshot({ path: test.info().outputPath("settings-sidebar-narrow.png") });
	await account.click();
	await expect(settings.getByRole("tab", { name: "Account", exact: true })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await page.setViewportSize({ width: 600, height: 720 });
	await expect(settings.locator(".dashboard-settings-sidebar-footer")).toBeHidden();
	await expect(settings.getByRole("tab", { name: "Account", exact: true })).toBeVisible();
	await page.setViewportSize({ width: 1440, height: 1000 });
	await expect(account).toBeVisible();
});
