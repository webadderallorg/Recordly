import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("shared results and refresh failures leave local projects in place", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getEditorStartupView = () => "home";
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			projects: [],
			entries: [
				{
					path: "/projects/demo.recordly",
					name: "Stable demo",
					updatedAt: 1759000000000,
					thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
					isCurrent: false,
					isInProjectsDirectory: true,
				},
			],
		});
		window.electronAPI.cloudShareManage = async () => {
			document.documentElement.dataset.sharesPending = "true";
			await new Promise<void>((resolve) =>
				window.addEventListener("test-release-shares", () => resolve(), { once: true }),
			);
			delete document.documentElement.dataset.sharesPending;
			if (document.documentElement.dataset.failedShares)
				return { success: false, error: "Cloud is temporarily unavailable" };
			return {
				success: true,
				videos: document.documentElement.dataset.emptyShares
					? []
					: [
							{
								code: "stable-share",
								title: "Stable share",
								url: "https://example.test/s/stable-share",
								ready: true,
							},
						],
			};
		};
	});
	await page.goto("/?windowType=editor&startupView=home");
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	const card = home.getByRole("button", { name: "Stable demo", exact: true });
	await expect(card).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("data-shares-pending", "true");
	const shared = home.getByRole("region", { name: "Recently shared videos" });
	const record = home.getByRole("button", { name: "Record new", exact: true });
	await expect(shared).toHaveCount(0);
	const before = { card: await card.boundingBox(), record: await record.boundingBox() };
	await page.evaluate(() => window.dispatchEvent(new Event("test-release-shares")));
	const sharedVideo = shared.getByRole("button", { name: "Open shared video: Stable share" });
	await expect(sharedVideo).toBeVisible();
	const sharedBounds = await sharedVideo.boundingBox();
	expect(await card.boundingBox()).toEqual(before.card);
	expect(await record.boundingBox()).toEqual(before.record);
	await page.evaluate(() => {
		document.documentElement.dataset.failedShares = "true";
		window.dispatchEvent(new Event("focus"));
	});
	await expect(page.locator("html")).toHaveAttribute("data-shares-pending", "true");
	await page.evaluate(() => window.dispatchEvent(new Event("test-release-shares")));
	await expect(shared.getByRole("status")).toHaveText("Could not load shared videos.");
	expect(await sharedVideo.boundingBox()).toEqual(sharedBounds);
	expect(await card.boundingBox()).toEqual(before.card);
	await page.evaluate(() => {
		delete document.documentElement.dataset.failedShares;
		document.documentElement.dataset.emptyShares = "true";
		window.dispatchEvent(new Event("focus"));
	});
	await expect(page.locator("html")).toHaveAttribute("data-shares-pending", "true");
	await expect(shared).toBeVisible();
	expect(await card.boundingBox()).toEqual(before.card);
	await page.evaluate(() => window.dispatchEvent(new Event("test-release-shares")));
	await expect(shared).toHaveCount(0);
	expect(await card.boundingBox()).toEqual(before.card);
	expect(await record.boundingBox()).toEqual(before.record);
});

for (const empty of [false, true]) {
	test(`known ${empty ? "empty library" : "project cards"} remain visible while Home saves and refreshes`, async ({
		page,
	}) => {
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(
			page,
			(empty) => {
				window.electronAPI.cloudShareManage = async () => ({ success: true, videos: [] });
				const listProjectFiles = async () => ({
					success: true as const,
					entries: empty
						? []
						: [
								{
									path: "/projects/demo.recordly",
									name: "Stable demo",
									updatedAt: 1759000000000,
									thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
									isCurrent: false,
									isInProjectsDirectory: true,
								},
							],
				});
				window.electronAPI.listProjectFiles = async () => {
					if (document.documentElement.dataset.trackHomeRefresh)
						document.documentElement.dataset.homeRefreshed = "true";
					return listProjectFiles();
				};
				const save = window.electronAPI.saveProjectFile;
				window.electronAPI.saveProjectFile = async (...args) => {
					if (document.documentElement.dataset.delayHomeSave) {
						document.documentElement.dataset.homeSavePending = "true";
						await new Promise<void>((resolve) =>
							window.addEventListener("test-release-save", () => resolve(), {
								once: true,
							}),
						);
					}
					return save(...args);
				};
			},
			empty,
		);
		await page.goto("/?windowType=editor");
		await expect(page.locator("html")).toHaveAttribute("data-project-creates", "1", {
			timeout: 15000,
		});
		await page.evaluate(() => {
			document.documentElement.dataset.trackHomeRefresh = "true";
		});
		await page.getByRole("button", { name: "Home", exact: true }).click();
		const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
		await expect(
			empty
				? home.getByRole("heading", { name: "No projects yet", exact: true })
				: home.getByRole("button", { name: "Stable demo", exact: true }),
		).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-home-refreshed", "true");
		await home.getByRole("button", { name: "Resume Untitled Project", exact: true }).click();
		await page.evaluate(() => {
			document.documentElement.dataset.delayHomeSave = "true";
		});
		await page.getByRole("button", { name: "Home", exact: true }).click();
		await expect(page.locator("html")).toHaveAttribute("data-home-save-pending", "true");
		await expect(
			empty
				? home.getByRole("heading", { name: "No projects yet", exact: true })
				: home.getByRole("button", { name: "Stable demo", exact: true }),
		).toBeVisible();
		await expect(home.getByLabel("Loading projects")).toHaveCount(0);
		await page.evaluate(() => window.dispatchEvent(new Event("test-release-save")));
	});
}
