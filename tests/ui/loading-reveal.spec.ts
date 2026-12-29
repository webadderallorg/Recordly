import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest as prod } from "./production";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
	test(`editor shows loaded content immediately with ${reducedMotion} motion`, async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion });
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(page, () => {
			window.electronAPI.getCurrentVideoPath = async () => {
				await new Promise<void>((resolve) => {
					window.addEventListener("test-release-loading", () => resolve(), {
						once: true,
					});
					document.documentElement.dataset.loadingHeld = "true";
				});
				return { success: true, path: `${location.origin}/tests/ui/fixtures/preview.mp4` };
			};
		});
		await page.goto("/?windowType=editor");
		await expect(page.locator("html")).toHaveAttribute("data-loading-held", "true");
		await expect(
			page.getByRole("status", { name: "Loading editor", exact: true }),
		).toBeVisible();
		// A video opens without a crossfade. Check the first loaded commit before a
		// delayed placeholder cleanup could hide a regression.
		const transition = page.locator(".loading-transition");
		await expect(transition).toHaveAttribute("data-loading", "true");
		const handoff = await transition.evaluate(
			(root) =>
				new Promise((resolve) => {
					const observer = new MutationObserver(() => {
						if (root.getAttribute("data-loading") !== "false") return;
						observer.disconnect();
						const content = root.firstElementChild;
						resolve({
							hasPlaceholder: Boolean(root.querySelector(".loading-placeholder")),
							opacity: content && getComputedStyle(content).opacity,
							inert: content?.hasAttribute("inert"),
							animated: content?.classList.contains("loading-content-enter"),
						});
					});
					observer.observe(root, { attributeFilter: ["data-loading"] });
					window.dispatchEvent(new Event("test-release-loading"));
				}),
		);
		expect(handoff).toEqual({
			hasPlaceholder: false,
			opacity: "1",
			inert: false,
			animated: false,
		});
		await expect(page.locator(".loading-placeholder")).toHaveCount(0);
		await expect(page.locator(".editor-inspector")).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading editor", exact: true })).toHaveCount(
			0,
		);
	});
}

for (const width of [1440, 1060, 800]) {
	const title = `Home bootstrap, React skeleton and loaded frame align at ${width}px`;
	prod(title, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
		await installDesktopBridgeOverrides(page, () => {
			window.electronAPI.getEditorStartupView = () => "home";
			window.electronAPI.listProjectFiles = async () => {
				await new Promise<void>((resolve) =>
					window.addEventListener("test-release-home-projects", () => resolve(), {
						once: true,
					}),
				);
				return {
					success: true,
					projects: [],
					entries: Array.from({ length: 4 }, (_, index) => ({
						path: `/projects/demo-${index}.recordly`,
						name:
							index === 0
								? "A long project title that would otherwise wrap and move later rows in the library"
								: `Demo ${index}`,
						updatedAt: 1759000000000,
						thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
						isCurrent: false,
						isInProjectsDirectory: true,
					})),
				};
			};
			const getUpdate = window.electronAPI.getCurrentUpdateToastPayload;
			window.electronAPI.getCurrentUpdateToastPayload = async () => {
				await new Promise<void>((resolve) =>
					window.addEventListener("test-release-home-update", () => resolve(), {
						once: true,
					}),
				);
				return getUpdate();
			};
		});
		let releaseHomeModule!: () => void;
		const pausedHomeModule = new Promise<void>((resolve) => {
			releaseHomeModule = resolve;
		});
		await page.route("**/components/video-editor/dashboard/HomeWindow.tsx*", async (route) => {
			await pausedHomeModule;
			await route.continue();
		});
		await page.route("**/src/main.tsx*", (route) => route.abort());
		await page.goto("/?windowType=editor&startupView=home");
		const bootstrap = {
			header: await page.locator(".boot-home .boot-header").boundingBox(),
			sidebar: await page.locator(".boot-home-sidebar").boundingBox(),
			panel: await page.locator(".boot-home-panel").boundingBox(),
			navigation: await page.locator(".boot-home-nav").boundingBox(),
			toolbar: await page.locator(".boot-home-toolbar").boundingBox(),
			firstCard: await page.locator(".boot-home-grid > div").first().boundingBox(),
			lastCard: await page.locator(".boot-home-grid > div").last().boundingBox(),
		};
		await page.unroute("**/src/main.tsx*");
		await page.reload({ waitUntil: "domcontentloaded" });
		await expect(page.getByRole("status", { name: "Loading home", exact: true })).toBeVisible();
		await expect(page.locator(".boot-home")).toHaveCount(0);
		const skeleton = {
			header: await page.locator(".app-frame-header").boundingBox(),
			sidebar: await page.locator("[data-loading-home-sidebar]").boundingBox(),
			panel: await page.locator("[data-loading-home-panel]").boundingBox(),
			navigation: await page.locator("[data-loading-home-sidebar] nav").boundingBox(),
			toolbar: await page.locator("[data-loading-home-panel] header").boundingBox(),
			firstCard: await page
				.locator("[data-loading-home-panel] .grid > div")
				.first()
				.boundingBox(),
			lastCard: await page
				.locator("[data-loading-home-panel] .grid > div")
				.last()
				.boundingBox(),
		};
		releaseHomeModule();
		const dashboard = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
		await expect(dashboard).toBeVisible();
		const pendingCards = dashboard.getByLabel("Loading projects").locator(":scope > div");
		await expect(pendingCards).toHaveCount(4);
		const pendingFirstCard = await pendingCards.first().boundingBox();
		const pendingLastCard = await pendingCards.last().boundingBox();
		const account = dashboard.getByRole("button", {
			name: "Recordly account",
			exact: true,
		});
		const upgrade = dashboard.getByRole("button", { name: "Upgrade", exact: true });
		await expect(account).toBeVisible();
		await expect(upgrade).toBeVisible();
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		const accountBounds = await account.boundingBox();
		const upgradeBounds = await upgrade.boundingBox();
		await page.evaluate(() => window.dispatchEvent(new Event("test-release-home-update")));
		await expect(
			dashboard.getByRole("button", { name: "Update available", exact: true }),
		).toBeVisible();
		expect(await account.boundingBox()).toEqual(accountBounds);
		expect(await upgrade.boundingBox()).toEqual(upgradeBounds);
		expect(await pendingCards.first().boundingBox()).toEqual(pendingFirstCard);
		expect(await pendingCards.last().boundingBox()).toEqual(pendingLastCard);
		await page.evaluate(() => window.dispatchEvent(new Event("test-release-home-projects")));
		await expect(dashboard.locator("main ul > li")).toHaveCount(5);
		const live = {
			header: await dashboard.locator(".app-frame-header").boundingBox(),
			sidebar: await dashboard
				.getByRole("complementary", { name: "Library navigation" })
				.boundingBox(),
			panel: await dashboard.locator(".app-frame-surface").boundingBox(),
			navigation: await dashboard.locator("aside nav").boundingBox(),
			toolbar: await dashboard.locator(".app-frame-surface header").boundingBox(),
			firstCard: await dashboard.locator("main ul > li").first().boundingBox(),
			lastCard: await dashboard.locator("main ul > li").nth(3).boundingBox(),
		};
		for (const region of [
			"header",
			"sidebar",
			"panel",
			"navigation",
			"toolbar",
			"firstCard",
			"lastCard",
		] as const) {
			const placeholders = [bootstrap[region], skeleton[region]];
			if (region === "firstCard") placeholders.push(pendingFirstCard);
			if (region === "lastCard") placeholders.push(pendingLastCard);
			for (const dimension of ["x", "y", "width", "height"] as const) {
				for (const placeholder of placeholders) {
					expect(
						Math.abs(placeholder![dimension] - live[region]![dimension]),
						`${region} ${dimension}`,
					).toBeLessThan(2);
				}
			}
		}
	});
}
