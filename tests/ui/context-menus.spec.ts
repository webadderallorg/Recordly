import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("timeline actions display saved shortcuts and share undo with the toolbar and keyboard", async ({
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
	const undo = page.getByRole("button", { name: "Undo", exact: true });
	const redo = page.getByRole("button", { name: "Redo", exact: true });
	const ruler = page.getByTestId("timeline-ruler").locator("..");

	await page.getByRole("button", { name: "Add Zoom (Z)", exact: true }).click();
	await expect(zooms).toHaveCount(1);
	await zooms.click({ button: "right" });
	const remove = menu.getByRole("menuitem", { name: /Delete Selected/ });
	await expect(remove).toContainText("⌘ + K");
	await remove.click();
	await expect(zooms).toHaveCount(0);
	await expect(menu).toBeHidden();

	await undo.click();
	await expect(zooms).toHaveCount(1);
	await ruler.click({ button: "right" });
	await menu.getByRole("menuitem", { name: /Redo/ }).click();
	await expect(zooms).toHaveCount(0);
	await page.keyboard.press("Meta+z");
	await expect(zooms).toHaveCount(1);

	await zooms.click();
	await page.keyboard.press("Meta+k");
	await expect(zooms).toHaveCount(0);
	await ruler.click({ button: "right" });
	await menu.getByRole("menuitem", { name: /Undo/ }).click();
	await expect(zooms).toHaveCount(1);
	await redo.click();
	await expect(zooms).toHaveCount(0);
});

test("library cards open the same options by right-click, keyboard and the options button", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.duplicateLibraryProject = async () => ({
			success: true,
			path: "/projects/Context Menu copy.recordly",
			warning: "Could not update recent projects",
		});
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			entries: [
				{
					path: "/projects/Context Menu.recordly",
					name: "Context Menu",
					updatedAt: Date.now(),
					thumbnailPath: null,
					isCurrent: false,
					isInProjectsDirectory: true,
				},
			],
		});
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const card = page.getByRole("button", { name: "Context Menu", exact: true }).first();
	const options = page.getByRole("button", { name: "Options for Context Menu", exact: true });
	const menu = page.getByRole("menu", { name: "Options for Context Menu", exact: true });

	await card.click({ button: "right" });
	await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await expect(card).toBeFocused();

	await page.keyboard.press("Shift+F10");
	await expect(menu.getByRole("menuitem", { name: "Show in folder" })).toBeVisible();
	await page.keyboard.press("Escape");
	await options.click();
	await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
	await menu.getByRole("menuitem", { name: "Duplicate project" }).click();
	await expect(page.getByText("Context Menu copy.recordly", { exact: true })).toBeVisible();
	await expect(page.getByText("Could not update recent projects")).toBeVisible();
});
