import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function openLibrary(page: Page) {
	await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getEditorStartupView = () => "home";
		window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			entries: Array.from({ length: 100 }, (_, index) => ({
				path: `/projects/${index + 1}.recordly`,
				name: `Clip ${index + 1}`,
				updatedAt: 1758000000000 - index,
				thumbnailPath: null,
				isCurrent: false,
				isInProjectsDirectory: true,
			})),
		});
		window.electronAPI.openProjectFileAtPath = async (path) => {
			document.documentElement.dataset.openedProject = path;
			return { success: false, canceled: true };
		};
	});
	await page.goto("/?windowType=editor&startupView=home");
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	const list = home.getByRole("list", { name: "Your projects" });
	const card = (index: number) =>
		list.getByRole("button", { name: `Clip ${index}`, exact: true });
	await expect(card(1)).toBeInViewport({ timeout: 20000 });
	return { home, list, card, scroller: home.getByRole("main") };
}

test("Home keeps a bounded grid and searches projects that have never mounted", async ({
	page,
}) => {
	const { home, list, scroller, card } = await openLibrary(page);
	const mounted = list.getByRole("listitem");
	await expect(mounted.first()).toHaveAttribute("aria-setsize", "101");
	await expect(mounted.first()).toHaveAttribute("aria-posinset", "1");
	await expect.poll(() => mounted.count()).toBeLessThan(40);
	await expect(card(100)).toHaveCount(0);

	const search = home.getByRole("textbox", { name: "Search projects" });
	await search.fill("Clip 87");
	await expect(card(87)).toBeInViewport();
	await expect(mounted).toHaveCount(1);
	await search.clear();
	await expect(card(1)).toBeInViewport();

	const middle = await scroller.evaluate((el) => {
		el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
		return el.scrollTop;
	});
	await expect(card(50)).toBeInViewport();
	const after = await scroller.evaluate((el) => el.scrollTop);
	expect(Math.abs(after - middle)).toBeLessThan(3);

	await scroller.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(card(100)).toBeInViewport();
	await expect(mounted.last()).toHaveAttribute("aria-posinset", "101");
	await expect(card(1)).toHaveCount(0);
	expect(await mounted.count()).toBeLessThan(40);
	const desktopHeight = await scroller.evaluate((el) => el.scrollHeight);
	await page.setViewportSize({ width: 1024, height: 768 });
	await expect
		.poll(() => scroller.evaluate((el) => el.scrollHeight))
		.toBeGreaterThan(desktopHeight);
	await scroller.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(card(100)).toBeInViewport();
	await card(100).click();
	await expect(page.locator("html")).toHaveAttribute(
		"data-opened-project",
		"/projects/100.recordly",
	);
});

test("Home keeps keyboard focus across unmounted rows", async ({ page }) => {
	const { card, list } = await openLibrary(page);
	await card(1).focus();
	await page.keyboard.press("ArrowRight");
	await expect(card(2)).toBeFocused();
	await page.keyboard.press("End");
	await expect(card(100)).toBeFocused();
	await expect(card(100)).toBeInViewport();
	await page.keyboard.press("ArrowLeft");
	await expect(card(99)).toBeFocused();
	await page.keyboard.press("Home");
	const recordTile = list.getByRole("button", { name: "Record new", exact: true });
	await expect(recordTile).toBeFocused();
	await page.keyboard.press("ArrowRight");
	await expect(card(1)).toBeFocused();
	await expect(card(1)).toBeInViewport();
	await page.keyboard.press("Tab");
	await expect(page.getByRole("button", { name: "Open Clip 1", exact: true })).toBeFocused();
});
test("Tab reaches the next project even when its row is not mounted", async ({ page }) => {
	const { list, card } = await openLibrary(page);
	const last = list.getByRole("listitem").last();
	const boundary = Number(await last.getAttribute("aria-posinset"));
	const options = list.getByRole("button", {
		name: `Options for Clip ${boundary - 1}`,
		exact: true,
	});
	// Focus an overscanned control without triggering the browser's automatic scroll.
	await options.evaluate((button) => button.focus({ preventScroll: true }));
	await expect(card(boundary)).toHaveCount(0);
	await page.keyboard.press("Tab");
	await expect(card(boundary)).toBeFocused();
	await expect(card(boundary)).toBeInViewport();
	await page.keyboard.press("Shift+Tab");
	await expect(options).toBeFocused();
});

test("Dragging a project from a distant row assigns it to a folder", async ({ page }) => {
	const { home, scroller, card } = await openLibrary(page);
	await home.getByRole("button", { name: "New folder", exact: true }).click();
	const folder = home.getByRole("button", { name: "Untitled folder", exact: true });
	await expect(folder).toBeVisible();
	await scroller.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(card(100)).toBeInViewport();
	await card(100).locator('[draggable="true"]').dragTo(folder);
	await folder.click();
	await expect(card(100)).toBeInViewport();
	await expect(card(99)).toHaveCount(0);
	await expect(
		home.getByRole("button", { name: "Remove Clip 100 from Untitled folder", exact: true }),
	).toBeVisible();
});
