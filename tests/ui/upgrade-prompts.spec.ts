import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest } from "./production";

// The local-export prompt is covered per plan in gif-optimization.spec.ts.

/** Opens the editor with Cloud billing reporting the given plan and share count. */
async function openEditor(
	page: Page,
	plan: "free" | "pro",
	recordings: number,
	{
		signedIn = true,
		classic = false,
		comparison = false,
	}: { signedIn?: boolean; classic?: boolean; comparison?: boolean } = {},
) {
	await installDesktopBridge(page, "preview.mp4", { signedIn, onboarded: true });
	await installDesktopBridgeOverrides(
		page,
		({ plan, recordings, comparison }) => {
			const getAppSetting = window.electronAPI.getAppSetting;
			window.electronAPI.getAppSetting = (key) =>
				key === "recordly.dev.onboardingDismissed" ? true : getAppSetting(key);
			const prices = [{ interval: "monthly" as const, unitAmount: 900, currency: "usd" }];
			window.electronAPI.cloudBilling = async ({ action }) => {
				if (action === "catalog")
					return {
						success: true,
						...(comparison ? { licensePreviewUsdCents: 6900 } : {}),
						prices,
						limits: {
							freeRecordingLimit: 5,
							freeMaxRecordingBytes: 1e9,
							plusMaxRecordingBytes: 1e10,
							plusWeeklyUploadLimit: 200,
							storageLimitBytes: 1e11,
						},
					};
				if (action !== "status") {
					if (action === "checkout") document.documentElement.dataset.checkout = "true";
					return { success: true };
				}
				return {
					success: true,
					billing: {
						plan,
						subscriptionStatus: plan === "pro" ? "active" : null,
						currentPeriodEnd: null,
						cancelAtPeriodEnd: false,
						checkoutAvailable: true,
						checkoutIntervals: ["monthly"],
						portalAvailable: plan === "pro",
						prices,
					},
					usage: {
						recordings,
						recordingLimit: plan === "pro" ? null : 5,
						maxRecordingBytes: 1e9,
						storageBytes: 0,
						storageLimitBytes: 1e11,
					},
				};
			};
		},
		{ plan, recordings, comparison },
	);
	await page.goto(classic ? "/?windowType=editor&upgradeModal=classic" : "/?windowType=editor");
	await expect(page.locator("video").first()).toBeAttached({ timeout: 20000 });
}

async function openShareLink(page: Page) {
	await page.getByRole("button", { name: "Publish", exact: true }).click();
	const publish = page.getByRole("dialog", { name: "Publish", exact: true });
	await publish.getByRole("row", { name: "Create share link", exact: true }).click();
	return publish;
}

const pricing = (page: Page) =>
	page.getByRole("dialog", {
		name: /^(Recordly Cloud|Share videos with a link)$/,
	});

test("Dev hides the Upgrade promotions in the editor and Home headers", async ({ page }) => {
	await openEditor(page, "free", 0);
	const releaseUpgrade = { name: /^Upgrade\b/ };
	const editor = page.locator(".editor-header");
	await expect(editor.getByRole("button", { name: "Publish", exact: true })).toBeVisible();
	await expect(editor.getByRole("button", releaseUpgrade)).toHaveCount(0);
	await page.waitForTimeout(2500);
	await expect(pricing(page)).toHaveCount(0);
	await editor.getByRole("button", { name: "Home", exact: true }).click();
	const header = page
		.getByRole("dialog", { name: "Projects dashboard" })
		.getByRole("banner")
		.first();
	await expect(
		header.getByRole("button", { name: "Recordly account", exact: true }),
	).toBeVisible();
	await expect(header.getByRole("button", releaseUpgrade)).toHaveCount(0);
});

test("signed-out users can sign in to share without going through pricing", async ({ page }) => {
	await openEditor(page, "free", 0, { signedIn: false });
	const publish = await openShareLink(page);
	await publish.getByRole("button", { name: "Sign in to share", exact: true }).click();
	await expect(
		page.getByRole("dialog", { name: "Sign in to Recordly", exact: true }),
	).toBeVisible();
	await expect(pricing(page)).toHaveCount(0);
});

test("Free accounts can open the share form with a slot remaining", async ({ page }) => {
	await openEditor(page, "free", 4);
	const publish = await openShareLink(page);
	await expect(publish.getByRole("button", { name: "Share", exact: true })).toBeEnabled();
	await expect(pricing(page)).toHaveCount(0);
});

async function openShareUpgrade(page: Page, heading = "Get Cloud to share") {
	const publish = await openShareLink(page);
	await expect(
		publish.getByText(
			/Delete recordings from Shared until you have fewer than 5 cloud recordings/,
		),
	).toBeVisible();
	await publish.getByRole("button", { name: "Upgrade", exact: true }).click();
	const modal = pricing(page);
	await expect(modal.getByRole("heading", { name: heading, exact: true })).toBeVisible();
	return modal;
}

test("Free accounts can choose to upgrade after using all five slots", async ({ page }) => {
	await openEditor(page, "free", 5, { comparison: true });
	const modal = await openShareUpgrade(page, "Share videos with a link");
	await expect(
		modal
			.getByRole("region", { name: "Cloud", exact: true })
			.getByText("Unlimited share links", { exact: true }),
	).toBeVisible();
	await expect(page.locator("html")).not.toHaveAttribute("data-checkout");
});

productionTest("a general upgrade clears the previous share heading", async ({ page }) => {
	await openEditor(page, "free", 5);
	const modal = await openShareUpgrade(page);
	await modal.getByRole("button", { name: "Close", exact: true }).click();
	await page.getByRole("button", { name: "Upgrade", exact: true }).click();
	await expect(
		modal.getByRole("heading", { name: "Upgrade to Cloud", exact: true }),
	).toBeVisible();
});

test("the classic modal uses the share heading", async ({ page }) => {
	await openEditor(page, "free", 6, { classic: true });
	await openShareUpgrade(page);
});

test("Pro users see a plain Share button", async ({ page }) => {
	await openEditor(page, "pro", 12);
	const publish = await openShareLink(page);
	await expect(publish.getByRole("button", { name: "Share", exact: true })).toBeVisible();
	await expect(publish.getByRole("button", { name: /^Share \(/ })).toHaveCount(0);
});
