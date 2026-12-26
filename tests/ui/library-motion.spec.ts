import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("project details and options reveal without moving the grid", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getEditorStartupView = () => "home";
		window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			entries: Array.from({ length: 5 }, (_, index) => ({
				path: `/projects/example-${index + 1}.recordly`,
				name: `Example project ${index + 1}`,
				updatedAt: 1758000000000 - index,
				thumbnailPath: null,
				isCurrent: false,
				isInProjectsDirectory: true,
			})),
		});
	});
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?windowType=editor&startupView=home");
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	const title = home.getByRole("button", { name: "Example project 1", exact: true });
	const third = home.getByRole("button", { name: "Example project 3", exact: true });
	const fourth = home.getByRole("button", { name: "Example project 4", exact: true });
	const fifth = home.getByRole("button", { name: "Example project 5", exact: true });
	await expect(fifth).toBeVisible({ timeout: 20000 });
	expect((await third.boundingBox())!.y).toBe((await title.boundingBox())!.y);
	expect((await fourth.boundingBox())!.y).toBeGreaterThan((await third.boundingBox())!.y);
	expect((await fifth.boundingBox())!.y).toBe((await fourth.boundingBox())!.y);
	const details = title.locator("..").locator("[data-project-details]");
	const options = home.getByRole("button", { name: "Options for Example project 1" });
	await expect(details).toHaveCSS("opacity", "0");
	await expect(options).toHaveCSS("opacity", "0");
	const card = title.locator("..");
	const rest = await card.boundingBox();
	const nextRow = await fourth.boundingBox();
	await expect(options).toHaveCSS("transition-duration", "0.12s");
	await title.hover();
	await expect(options).toHaveCSS("transition-duration", "0.24s");
	await expect(details).toHaveCSS("transition-duration", "0.24s");
	await expect(options).toHaveCSS("opacity", "1");
	await expect(details).toHaveCSS("opacity", "1");
	expect(await card.boundingBox()).toEqual(rest);
	expect(await fourth.boundingBox()).toEqual(nextRow);
	const thumbnail = (await title.boundingBox())!;
	expect((await details.boundingBox())!.y).toBeGreaterThan(thumbnail.y + thumbnail.height);
	await page.mouse.move(0, 0);
	await expect(options).toHaveCSS("opacity", "0");
	await expect(details).toHaveCSS("opacity", "0");

	const addFolder = card.getByRole("button", { name: "Add folder to Example project 1" });
	await addFolder.focus();
	await expect(addFolder).toBeFocused();
	await expect(details).toHaveCSS("opacity", "1");
	await expect(options).toHaveCSS("transition-duration", "0s");
	await expect(options).toHaveCSS("opacity", "1");
	await home.getByRole("textbox", { name: "Search projects" }).focus();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await title.hover();
	await expect(options).toHaveCSS("transition-duration", "0s");
	await expect(options).toHaveCSS("opacity", "1");
	await expect(details).toHaveCSS("opacity", "1");
});
