import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

// The local-export prompt is covered per plan in gif-optimization.spec.ts.

/** Opens the editor with Cloud billing reporting the given plan and share count. */
async function openEditor(
	page: Page,
	plan: "free" | "pro",
	recordings: number,
	{ signedIn = true, classic = false }: { signedIn?: boolean; classic?: boolean } = {},
) {
	await installDesktopBridge(page, "preview.mp4", { signedIn, onboarded: true });
	await installDesktopBridgeOverrides(
		page,
		({ plan, recordings }) => {
			const getAppSetting = window.electronAPI.getAppSetting;
			window.electronAPI.getAppSetting = (key) =>
				key === "recordly.dev.onboardingDismissed" ? true : getAppSetting(key);
			const prices = [{ interval: "monthly" as const, unitAmount: 900, currency: "usd" }];
			window.electronAPI.cloudBilling = async ({ action }) => {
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
						recordingLimit: plan === "pro" ? null : 0,
						maxRecordingBytes: 1e9,
						storageBytes: 0,
						storageLimitBytes: 1e11,
					},
				};
			};
		},
		{ plan, recordings },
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

const pricing = (page: Page) => page.getByRole("dialog", { name: "Recordly Plus", exact: true });

test("opening the editor does not show the upgrade modal", async ({ page }) => {
	await openEditor(page, "free", 0);
	await page.waitForTimeout(2500);
	await expect(pricing(page)).toHaveCount(0);
});

test("signing in from the share upgrade returns to pricing before checkout", async ({ page }) => {
	await openEditor(page, "free", 0, { signedIn: false });
	const modal = pricing(page);
	const signInToUpgrade = modal.getByRole("button", { name: "Sign in to upgrade", exact: true });
	const checkout = modal.getByRole("button", { name: "Continue to checkout", exact: true });
	const upgradeHeading = modal.getByRole("heading", { name: "Get Plus to share", exact: true });
	const signIn = page.getByRole("dialog", { name: "Sign in to Recordly", exact: true });

	await openShareLink(page);
	await expect(upgradeHeading).toBeVisible();
	await signInToUpgrade.click();
	await expect(signIn).toBeVisible();
	await signIn.getByRole("button", { name: "Close", exact: true }).click();
	await expect(signIn).toHaveCount(0);
	await expect(modal).toHaveCount(0);

	await openShareLink(page);
	await signInToUpgrade.click();
	await signIn.getByRole("textbox", { name: /^Email\*?$/ }).fill("test@email.com");
	await signIn.getByRole("button", { name: "Email me a code" }).click();
	await signIn.getByRole("textbox", { name: "Enter code sent to test@email.com" }).fill("123456");
	await signIn.getByRole("button", { name: "Verify and continue", exact: true }).click();
	await expect(signIn).toHaveCount(0);
	await expect(modal).toBeVisible();
	await expect(upgradeHeading).toBeVisible();
	await expect(checkout).toBeEnabled();
	await expect(page.locator("html")).not.toHaveAttribute("data-checkout");
	await checkout.click();
	await expect(page.locator("html")).toHaveAttribute("data-checkout", "true");
});

for (const recordings of [0, 5]) {
	test(`Free accounts with ${recordings} existing shares see the upgrade modal when creating a link`, async ({
		page,
	}) => {
		await openEditor(page, "free", recordings);
		const publish = await openShareLink(page);
		const modal = pricing(page);
		await expect(
			modal.getByRole("heading", { name: "Get Plus to share", exact: true }),
		).toBeVisible();
		await expect(modal.getByRole("listitem").first()).toHaveText(
			"Unlimited links with 1080p playback",
		);
		await expect(publish).toHaveCount(0);
		await expect(page.locator("html")).not.toHaveAttribute("data-checkout");
	});
}

test("a general upgrade clears the previous share heading", async ({ page }) => {
	await openEditor(page, "free", 0);
	await openShareLink(page);
	const modal = pricing(page);
	await expect(
		modal.getByRole("heading", { name: "Get Plus to share", exact: true }),
	).toBeVisible();
	await modal.getByRole("button", { name: "Close", exact: true }).click();
	await page.getByRole("button", { name: "Upgrade", exact: true }).click();
	await expect(
		modal.getByRole("heading", { name: "Upgrade to Plus", exact: true }),
	).toBeVisible();
});

test("the classic modal uses the share heading", async ({ page }) => {
	await openEditor(page, "free", 0, { classic: true });
	await openShareLink(page);
	await expect(
		pricing(page).getByRole("heading", { name: "Get Plus to share", exact: true }),
	).toBeVisible();
});

test("Pro users see a plain Share button", async ({ page }) => {
	await openEditor(page, "pro", 12);
	const publish = await openShareLink(page);
	await expect(publish.getByRole("button", { name: "Share", exact: true })).toBeVisible();
	await expect(publish.getByRole("button", { name: /^Share \(/ })).toHaveCount(0);
});
