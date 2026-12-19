import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

const auditUrl = process.env.RECORDLY_HOME_AUDIT_URL;
test.use({ video: auditUrl ? "on" : "off" });

test.describe("cold Home geometry", () => {
	test.describe.configure({ mode: "parallel" });
	for (const width of [390, 1440]) {
		test(`boot and loaded Library tiles align at ${width}px`, async ({ page }, testInfo) => {
			test.setTimeout(120000);
			await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
			await installDesktopBridge(page);
			await installDesktopBridgeOverrides(page, () => {
				window.electronAPI.getEditorStartupView = () => "home";
				window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
				window.electronAPI.listProjectFiles = async () => ({
					success: true,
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
				window.electronAPI.cloudShareManage = async () => ({ success: true, videos: [] });
			});
			await page.addInitScript(() => {
				const shifts: Array<{ time: number; score: number }> = [];
				document.addEventListener("test-home-shifts", () => {
					document.documentElement.dataset.testHomeShifts = JSON.stringify(shifts);
				});
				new PerformanceObserver((observer) => {
					for (const entry of observer.getEntries() as Array<
						PerformanceEntry & { value: number; hadRecentInput: boolean }
					>) {
						if (!entry.hadRecentInput)
							shifts.push({ time: entry.startTime, score: entry.value });
					}
				}).observe({ type: "layout-shift", buffered: true });
			});
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Network.enable");
			await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
			if (auditUrl) {
				await cdp.send("Network.emulateNetworkConditions", {
					offline: false,
					latency: 562.5,
					downloadThroughput: 180000,
					uploadThroughput: 84375,
				});
				if (width === 390) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
			}
			let startRenderer!: () => void;
			const renderer = new Promise<void>((resolve) => {
				startRenderer = resolve;
			});
			await page.route(
				auditUrl ? /\/assets\/index-[^/]+\.js$/ : "**/src/main.tsx",
				async (route) => {
					await renderer;
					await route.continue();
				},
			);
			if (auditUrl) {
				await page.route("**/tests/ui/fixtures/recording-thumbnail.jpg", (route) =>
					route.fulfill({ path: "tests/ui/fixtures/recording-thumbnail.jpg" }),
				);
			}
			await page.goto(`${auditUrl ?? ""}/?windowType=editor&startupView=home`, {
				waitUntil: "commit",
			});
			const firstBootTile = page.locator(".boot-home-grid > div > i").first();
			await expect(firstBootTile).toBeVisible({ timeout: 20000 });
			const before = await firstBootTile.boundingBox();
			if (auditUrl) await page.waitForTimeout(1000);
			startRenderer();
			const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
			const firstTile = home.getByRole("button", { name: "Record new", exact: true });
			await expect(firstTile).toBeVisible({ timeout: 90000 });
			const after = await firstTile.locator("span[aria-hidden]").boundingBox();
			if (auditUrl) {
				await page.waitForLoadState("networkidle");
				await page.waitForTimeout(3000);
				const shifts = await page.evaluate(() => {
					document.dispatchEvent(new Event("test-home-shifts"));
					return document.documentElement.dataset.testHomeShifts;
				});
				await testInfo.attach("home-shifts.json", {
					body: JSON.stringify({ before, after, shifts: JSON.parse(shifts ?? "[]") }),
					contentType: "application/json",
				});
			}
			expect(before).not.toBeNull();
			expect(after).not.toBeNull();
			for (const axis of ["y", "width", "x", "height"] as const) {
				expect(Math.abs(before![axis] - after![axis]), axis).toBeLessThanOrEqual(1);
			}
		});
	}
});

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
