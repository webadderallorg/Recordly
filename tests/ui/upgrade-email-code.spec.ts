import { test as devTest, expect, type Locator, type Page } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { productionTest as test } from "./production";

async function openUpgrade(page: Page, official: boolean) {
	await installDesktopBridge(page, "preview.mp4", { signedIn: false });
	await installDesktopBridgeOverrides(
		page,
		(official) => {
			window.electronAPI.getEditorStartupView = () => "home";
			window.electronAPI.getCurrentVideoPath = async () => ({ success: false });
			window.electronAPI.isOfficialRelease = async () => official;
			window.electronAPI.getPlatform = async () => "darwin";
			const prices = [
				{ interval: "monthly" as const, unitAmount: 1500, currency: "usd" },
				{ interval: "yearly" as const, unitAmount: 10800, currency: "usd" },
			];
			window.electronAPI.cloudBilling = async ({ action, token }) => {
				if (action === "catalog")
					return {
						success: true,
						licensePreviewUsdCents: 6900,
						prices,
						limits: {
							freeRecordingLimit: 5,
							freeMaxRecordingBytes: 1e9,
							plusMaxRecordingBytes: 1e10,
							storageLimitBytes: null,
						},
					};
				if (action !== "status") {
					document.documentElement.dataset.unexpectedCheckout = action;
					return { success: false, error: "Checkout was not requested" };
				}
				if (!token) return { success: false, httpStatus: 401, error: "Sign in to upgrade" };
				return {
					success: true,
					billing: {
						plan: "free",
						subscriptionStatus: null,
						currentPeriodEnd: null,
						cancelAtPeriodEnd: false,
						checkoutAvailable: true,
						checkoutIntervals: ["monthly", "yearly"],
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
			};
		},
		official,
	);
	await page.goto("/?windowType=editor&startupView=home");
	await page.getByRole("button", { name: "Upgrade", exact: true }).click();
	return page.getByRole("dialog", { name: "Upgrade Recordly", exact: true });
}

test("Upgrade resumes the selected Cloud plan after email code sign-in", async ({ page }) => {
	const upgrade = await openUpgrade(page, true);
	await signInFromUpgrade(page, upgrade);
	await expect(
		upgrade.getByRole("button", { name: "Start subscription", exact: true }),
	).toBeEnabled();
});

devTest(
	"Dev compares plans and resumes Cloud after email code without starting checkout",
	async ({ page }) => {
		const upgrade = await openUpgrade(page, false);
		const desktop = upgrade.getByRole("region", { name: "Desktop license", exact: true });
		const cloud = upgrade.getByRole("region", { name: "Cloud", exact: true });
		const unavailable = desktop.getByRole("button", { name: "Not yet available", exact: true });
		await expect(desktop.getByText("$69", { exact: true })).toHaveCount(1);
		await expect(cloud.getByText("$108 billed yearly", { exact: true })).toBeVisible();
		for (const plan of [desktop, cloud]) {
			await expect(plan.getByText("Automatically redact sensitive data")).toBeVisible();
		}
		await expect(unavailable).toBeDisabled();
		await signInFromUpgrade(page, upgrade);
		await expect(unavailable).toBeDisabled();
		await expect(cloud.getByRole("button", { name: "Start subscription" })).toBeEnabled();
	},
);

async function signInFromUpgrade(page: Page, upgrade: Locator) {
	const cloud = upgrade.getByRole("region", { name: "Cloud", exact: true });
	await cloud.getByText("Monthly", { exact: true }).click();
	await cloud.getByRole("button", { name: "Sign in to upgrade", exact: true }).click();
	await expect(upgrade).not.toBeVisible();

	await page.getByLabel("Email", { exact: true }).fill("test@email.com");
	await page.getByRole("button", { name: "Email me a code", exact: true }).click();
	const code = page.getByLabel("Enter code sent to test@email.com", { exact: true });
	await code.fill("123456");
	const result = page.waitForRequest("https://auth.recordly.test/auth/v1/verify");
	await page.getByRole("button", { name: "Verify and continue", exact: true }).click();
	expect((await result).postDataJSON()).toMatchObject({ token: "123456", type: "email" });

	await expect(cloud.getByRole("radio", { name: "Monthly", exact: true })).toBeChecked();
	await expect(page.locator("html")).not.toHaveAttribute("data-unexpected-checkout");
}
