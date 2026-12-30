import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function openUpgrade(
	page: Page,
	yearly = false,
	official = false,
	sales = false,
	platform: "darwin" | "win32" | "linux" = "darwin",
	relaunch = false,
) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		({ yearly, official, sales, platform, relaunch }) => {
			window.electronAPI.isOfficialRelease = async () => official;
			window.electronAPI.getPlatform = async () => platform;
			if (sales)
				window.electronAPI.desktopLicense = async () => ({
					state: "inactive",
					checkoutReady: true,
				});
			const returning = relaunch && sessionStorage.getItem("returning") === "true";
			if (relaunch) {
				sessionStorage.setItem("returning", "true");
				const api = window.electronAPI;
				const get = api.getAppSetting;
				const set = api.setAppSetting;
				api.getAppSetting = (key) =>
					key.startsWith("recordly:pricing:")
						? JSON.parse(sessionStorage.getItem(key) ?? "null")
						: get(key);
				api.setAppSetting = (key, value, ...args) => {
					if (key.startsWith("recordly:pricing:"))
						sessionStorage.setItem(key, JSON.stringify(value));
					return set(key, value, ...args);
				};
			}
			const ready = returning
				? new Promise<void>((resolve) =>
						window.addEventListener("resume-billing", () => resolve(), { once: true }),
					)
				: Promise.resolve();
			const prices = [
				{
					interval: "monthly",
					unitAmount: 900,
					regularUnitAmount: 1500,
					promotion: "early_bird",
					currency: "usd",
				},
				...(yearly
					? [
							{
								interval: "yearly",
								unitAmount: returning ? 12000 : 10800,
								currency: "usd",
							},
						]
					: []),
			];
			window.electronAPI.cloudBilling = async ({ action, interval, devices, total }) => {
				await ready;
				if (action === "catalog")
					return {
						success: true,
						prices,
						limits: {
							freeRecordingLimit: 5,
							freeMaxRecordingBytes: 1e9,
							plusMaxRecordingBytes: 1e10,
							plusWeeklyUploadLimit: 200,
							storageLimitBytes: 1e11,
						},
					};
				if (action === "status")
					return {
						success: true,
						billing: {
							plan: "free",
							...(sales ? { desktopOffer: "usd69-v1" as const } : {}),
							subscriptionStatus: null,
							currentPeriodEnd: null,
							cancelAtPeriodEnd: false,
							checkoutAvailable: true,
							checkoutIntervals: yearly ? ["monthly", "yearly"] : ["monthly"],
							portalAvailable: false,
							prices,
						},
						usage: {
							recordings: 0,
							recordingLimit: 5,
							maxRecordingBytes: 1e9,
							storageBytes: 0,
							storageLimitBytes: 1e11,
						},
					};
				document.documentElement.dataset.billingAction = action;
				if (action === "desktop")
					document.documentElement.dataset.purchase = JSON.stringify({ devices, total });
				document.documentElement.dataset.billingInterval = interval;
				return { success: true };
			};
		},
		{ yearly, official, sales, platform, relaunch },
	);
	await page.goto("/tests/ui/billing-usage.html");
	await page.getByRole("button", { name: "Open test pricing", exact: true }).click();
	const dialog = page.getByRole("dialog", {
		name: official ? "Upgrade Recordly" : "Recordly Cloud",
		exact: true,
	});
	await expect(page.getByTestId("verified-plan")).toHaveText("free");
	await expect(
		dialog.getByRole("button", {
			name: official ? "Start subscription" : "Continue to checkout",
			exact: true,
		}),
	).toBeEnabled();
	return dialog;
}

for (const viewport of [
	{ width: 1440, height: 1000 },
	{ width: 1024, height: 640 },
	{ width: 820, height: 700 },
	{ width: 390, height: 844 },
	{ width: 320, height: 640 },
]) {
	test(`split upgrade fits and dismisses at ${viewport.width}px`, async ({ page }) => {
		await page.setViewportSize(viewport);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const dialog = await openUpgrade(page);
		const heading = dialog.getByRole("heading", { name: "Upgrade to Cloud", exact: true });
		await expect(heading).toBeVisible();
		const icon = dialog.locator(".split-upgrade-icon");
		await expect(icon).toBeInViewport();
		await expect(icon).toHaveJSProperty("naturalWidth", 512);
		await expect(icon).toHaveCSS("mask-image", /linear-gradient/);
		await expect(
			dialog.getByText("For professionals and small teams", { exact: true }),
		).toBeVisible();
		await expect(heading).toHaveCSS("font-family", /^"Webadderall Sans",/);
		await expect
			.poll(() =>
				page.evaluate(
					async () => (await document.fonts.load('400 13px "Webadderall Sans"')).length,
				),
			)
			.toBeGreaterThan(0);
		await expect(dialog.locator("video")).toHaveCount(0);
		await expect(dialog.getByRole("navigation", { name: "Legal and support" })).toHaveCount(0);
		await expect(dialog.locator(".pricing-legal-consent")).toHaveCount(0);
		await expect(dialog.getByText(/self-built versions remain AGPLv3/i)).toHaveCount(0);
		await expect(dialog.getByRole("switch", { name: "Yearly" })).toHaveCount(0);
		const benefits = dialog.getByRole("list", { name: "Your Cloud benefits" });
		await expect(benefits).toBeVisible();
		await expect(benefits).toHaveCSS("font-family", /^Inter,/);
		await expect(dialog.locator(".split-upgrade-benefits li")).toHaveText([
			"Unlimited links with 1080p playback",
			"Store everything on the cloud",
			"Mask sensitive data in recordings",
		]);
		await expect(
			dialog.locator(".split-upgrade-preview, .split-upgrade-window-bar"),
		).toHaveCount(0);
		const plan = dialog.locator(".split-upgrade-plan");
		const footer = dialog.locator(".split-upgrade-purchase");
		const price = plan.locator(".pricing-price");
		const period = plan.locator(".split-upgrade-price-period");
		const purchase = footer.getByRole("button", { name: "Continue to checkout", exact: true });
		await expect(purchase).toHaveCSS("font-family", /^"Webadderall Sans",/);
		await expect(price).toHaveText("$9");
		await expect(price).toHaveCSS("font-family", /^"Webadderall Sans",/);
		await expect(period).toHaveText("first month");
		await expect(period).toHaveCSS("font-family", /^Inter,/);
		const renewal = dialog.locator(".split-upgrade-price-note");
		await expect(renewal).toHaveText("Then $15/month");
		await expect(renewal).toHaveCSS(
			"color",
			await period.evaluate((el) => getComputedStyle(el).color),
		);
		await expect(dialog.getByText("Early bird price ends with Recordly 2.0")).toHaveCount(0);
		const trust = dialog.getByText("Cancel anytime · Secure checkout by Stripe", {
			exact: true,
		});
		await expect(trust).toHaveCount(0);
		await expect(purchase).toBeInViewport();
		await expect(dialog.locator(".pricing-payment-methods")).toHaveCount(0);
		expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		const box = await dialog.boundingBox();
		const iconBox = (await icon.boundingBox())!;
		const headingBox = (await heading.boundingBox())!;
		const benefitsBox = (await benefits.boundingBox())!;
		const footerBox = (await footer.boundingBox())!;
		const planBox = (await plan.boundingBox())!;
		const purchaseBox = (await purchase.boundingBox())!;
		expect(iconBox.y + iconBox.height / 2).toBeLessThan(headingBox.y);
		expect(
			Math.abs(iconBox.x + iconBox.width / 2 - (headingBox.x + headingBox.width / 2)),
		).toBeLessThan(2);
		expect(headingBox.y + headingBox.height).toBeLessThan(benefitsBox.y);
		expect(benefitsBox.y + benefitsBox.height).toBeLessThan(planBox.y);
		expect(planBox.y + planBox.height).toBeLessThan(purchaseBox.y);
		expect(Math.abs(purchaseBox.width - footerBox.width)).toBeLessThan(2);
		expect(box!.x).toBeGreaterThanOrEqual(0);
		expect(box!.y).toBeGreaterThanOrEqual(0);
		expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
		for (const theme of ["light", "dark"]) {
			await page.evaluate((theme) => {
				document.documentElement.classList.toggle("dark", theme === "dark");
				document.documentElement.classList.toggle("light", theme === "light");
				document.documentElement.dataset.theme = theme;
				document.documentElement.style.colorScheme = theme;
			}, theme);
			await dialog.screenshot({
				path: test.info().outputPath(`upgrade-${theme}-${viewport.width}.png`),
				animations: "disabled",
			});
		}
		await expect(dialog.getByRole("button", { name: "Maybe later", exact: true })).toHaveCount(
			0,
		);
		await dialog.getByRole("button", { name: "Close", exact: true }).click();
		await expect(dialog).not.toBeVisible();
		await expect(page.locator("html")).not.toHaveAttribute("data-billing-action");
		await page.getByRole("button", { name: "Open test pricing", exact: true }).click();
		await page.keyboard.press("Escape");
		await expect(dialog).not.toBeVisible();
	});
}

test("the redesign stays monthly-only when the catalog has no yearly price", async ({ page }) => {
	const dialog = await openUpgrade(page);
	await expect(dialog.getByRole("switch", { name: "Yearly" })).toHaveCount(0);
	await expect(dialog.locator(".pricing-saving")).toHaveCount(0);
	await dialog.getByRole("button", { name: "Continue to checkout", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-billing-interval", "monthly");
});

test("the redesign defaults to verified yearly billing and checks out the picked plan", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	const dialog = await openUpgrade(page, true);
	const period = dialog.getByRole("group", { name: "Billing period" });
	const yearly = period.getByRole("switch", { name: "Yearly" });
	const switchControl = period.locator('[data-slot="switch-control"]');
	const savings = period.locator(".split-upgrade-saving");
	await expect(savings.getByText("-40%", { exact: true })).toBeVisible();
	await expect(savings).toHaveCSS("transform", "none");
	await expect(yearly).toBeChecked();
	await expect(dialog.locator(".pricing-price")).toHaveText("$9");
	await expect(dialog.getByText("$9/month", { exact: true })).toBeVisible();
	await expect(dialog.locator("del")).toHaveCount(0);
	await expect(dialog.getByText("$108 billed yearly", { exact: true })).toBeVisible();

	const thumb = period.locator('[data-slot="switch-thumb"]');
	const yearlyThumb = (await thumb.boundingBox())!;
	const y = yearlyThumb.y + yearlyThumb.height / 2;
	const x = yearlyThumb.x + yearlyThumb.width / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 6, y);
	await expect.poll(async () => (await thumb.boundingBox())!.x).toBeLessThan(yearlyThumb.x - 4);
	await expect(yearly).toBeChecked();
	await page.mouse.move(x - 16, y);
	await page.mouse.up();
	await expect(yearly).not.toBeChecked();

	const monthlyThumb = (await thumb.boundingBox())!;
	await page.mouse.move(monthlyThumb.x + monthlyThumb.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(monthlyThumb.x + monthlyThumb.width / 2 + 16, y);
	await page.mouse.up();
	await expect(yearly).toBeChecked();

	await yearly.press("Space");
	await expect(yearly).not.toBeChecked();
	await expect(dialog.getByText("Then $15/month", { exact: true })).toBeVisible();
	await switchControl.click();
	await expect(yearly).toBeChecked();
	await dialog.getByRole("button", { name: "Continue to checkout", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-billing-action", "checkout");
	await expect(page.locator("html")).toHaveAttribute("data-billing-interval", "yearly");
	await expect(
		dialog.getByRole("button", { name: "Check payment status", exact: true }),
	).toBeVisible();
	const returnToCheckout = dialog.getByRole("button", {
		name: "Return to checkout",
		exact: true,
	});
	await expect(returnToCheckout).toBeVisible();
	await switchControl.click();
	await expect(returnToCheckout).toHaveCount(0);
	await expect(dialog.getByRole("button", { name: "Continue to checkout" })).toBeEnabled();
	await expect(page.locator("html")).toHaveAttribute("data-billing-interval", "yearly");
	await switchControl.click();
	await expect(returnToCheckout).toBeVisible();
});

for (const width of [1440, 390, 320]) {
	test(
		"changing devices preserves the one-time caption and Cloud checkout at " + width + "px",
		async ({ page }) => {
			await page.setViewportSize({ width, height: 740 });
			await page.emulateMedia({ reducedMotion: "reduce" });
			const dialog = await openUpgrade(page, true, true);
			const desktop = dialog.getByRole("region", { name: "Desktop license" });
			const cloud = dialog.getByRole("region", { name: "Cloud" });
			await expect(desktop.getByText("$69", { exact: true })).toHaveCount(1);
			await expect(
				desktop.getByRole("button", { name: "Retry loading pricing" }),
			).toBeEnabled();
			const caption = desktop.getByText("One-time payment", { exact: true });
			await expect(caption).toBeVisible();
			const slider = desktop.getByRole("slider");
			await slider.press("ArrowRight");
			await expect(caption).toBeVisible();
			await slider.press("ArrowRight");
			await expect(caption).toBeVisible();
			await expect(desktop.getByText("$128.34", { exact: true })).toHaveCount(1);
			await expect(cloud.getByText("$108 billed yearly")).toBeVisible();
			await cloud.getByText("Monthly", { exact: true }).click();
			await expect(cloud.getByText("Then $15/month")).toBeVisible();
			await expect(desktop.getByText("$128.34", { exact: true })).toHaveCount(1);
			if (width < 720) {
				await desktop.getByRole("button", { name: "What’s included" }).click();
			}
			await expect(desktop.getByText("Commercial desktop use")).toBeVisible();
			expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
			await expect(page.locator("html")).not.toHaveAttribute("data-billing-action");
			await cloud.getByRole("button", { name: "Start subscription" }).click();
			await expect(page.locator("html")).toHaveAttribute("data-billing-interval", "monthly");
			await expect(page.getByRole("button", { name: "Return to checkout" })).toBeVisible();
		},
	);
}

for (const platform of ["darwin", "win32", "linux"] as const) {
	test(`lists the Cloud-only redaction benefit only on macOS (${platform})`, async ({ page }) => {
		const dialog = await openUpgrade(page, false, false, false, platform);
		const list = dialog.getByRole("list", { name: "Your Cloud benefits" });
		await expect(list).toBeVisible();
		const redaction = list.getByText("Mask sensitive data in recordings", { exact: true });
		if (platform === "darwin") await expect(redaction).toBeVisible();
		else await expect(redaction).toHaveCount(0);
	});

	test(`lists the redaction benefit only on macOS (${platform})`, async ({ page }) => {
		const dialog = await openUpgrade(page, true, true, true, platform);
		for (const name of ["Desktop license", "Cloud"]) {
			const plan = dialog.getByRole("region", { name, exact: true });
			await expect(plan).toBeVisible();
			const redaction = plan.getByText("Mask sensitive data in recordings", {
				exact: true,
			});
			if (platform === "darwin") await expect(redaction).toBeVisible();
			else await expect(redaction).toHaveCount(0);
		}
	});
}

test("sends the selected desktop quote without starting a subscription", async ({ page }) => {
	const dialog = await openUpgrade(page, true, true, true);
	const desktop = dialog.getByRole("region", { name: "Desktop license" });
	const slider = desktop.getByRole("slider");
	await slider.press("ArrowRight");
	await slider.press("ArrowRight");
	await desktop.getByRole("button", { name: "Buy now" }).click();
	await expect(page.locator("html")).toHaveAttribute("data-billing-action", "desktop");
	await expect(page.locator("html")).toHaveAttribute(
		"data-purchase",
		JSON.stringify({ devices: 3, total: 12834 }),
	);
});

test("a relaunch shows prices before billing responds, then replaces them in place", async ({
	page,
}) => {
	const dialog = await openUpgrade(page, true, true, true, "darwin", true);
	await page.reload();
	await page.getByRole("button", { name: "Open test pricing", exact: true }).click();
	await expect(dialog.getByText("$108 billed yearly")).toBeVisible();
	await expect(dialog.getByText("$69", { exact: true })).toBeVisible();
	await expect(dialog.getByText("Loading pricing…")).toHaveCount(0);
	const subscribe = dialog.getByRole("button", { name: "Start subscription" });
	const buy = dialog.getByRole("button", { name: "Buy now" });
	await expect(subscribe).toBeDisabled();
	await expect(buy).toBeDisabled();
	await dialog.getByText("Monthly", { exact: true }).click();
	await expect(dialog.getByText("$108 billed yearly")).toHaveCount(0);
	await dialog.getByRole("radio", { name: /^Yearly/ }).click();
	await page.evaluate(() => window.dispatchEvent(new Event("resume-billing")));
	await expect(dialog.getByText("$120 billed yearly")).toBeVisible();
	await expect(subscribe).toBeEnabled();
	await expect(buy).toBeEnabled();
});
