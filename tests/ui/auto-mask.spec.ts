import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { fixturePlusStatus } from "./fixturePlusStatus";
import { productionTest } from "./production";

async function openEditor(
	page: Page,
	access: "free" | "cloud" | "desktop",
	platform: "darwin" | "win32" | "linux" = "darwin",
) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(
		page,
		({ access, paid, platform }) => {
			window.electronAPI.getPlatform = async () => platform;
			window.electronAPI.cloudBilling = async ({ action }) => {
				if (action !== "status") return { success: false, error: "No test catalog" };
				if (access === "cloud") return paid;
				return {
					...paid,
					billing: { ...paid.billing, plan: "free", subscriptionStatus: null },
					usage: { ...paid.usage, recordingLimit: 5 },
				};
			};
			window.electronAPI.desktopLicense = async () =>
				access === "desktop"
					? { state: "active", updatesBefore: 2_000_000_000, installation: "12345678" }
					: { state: "inactive" };
			window.electronAPI.scanMaskRegions = async ({ startMs, endMs, modes }) => {
				document.documentElement.dataset.redactScan = "started";
				if (!modes.includes("sensitive") || !modes.includes("faces"))
					throw new Error("Missing category");
				return Array.from({ length: Math.ceil((endMs - startMs) / 100) }, (_, i) => {
					const timeMs = startMs + 100 * i;
					return {
						timeMs,
						boxes:
							timeMs < 500
								? []
								: [
										{
											x: 0.1,
											y: 0.2,
											width: 0.2,
											height: 0.2,
											kind: "faces" as const,
										},
										{
											x: 0.5,
											y: 0.6,
											width: 0.4,
											height: 0.1,
											kind: "text" as const,
										},
									],
					};
				});
			};
		},
		{ access, paid: fixturePlusStatus(), platform },
	);
	await page.goto("/?windowType=editor");
	const redact = page.locator(".editor-playback-tools").getByRole("button", {
		name: "Redact",
		exact: true,
	});
	if (platform === "darwin") await expect(redact).toBeEnabled({ timeout: 30000 });
	return redact;
}

for (const platform of ["win32", "linux"] as const) {
	test(`Redact is hidden on ${platform} in dev even with a scanner bridge`, async ({ page }) => {
		const redact = await openEditor(page, "free", platform);
		await expect(page.locator(".editor-playback-tools")).toBeVisible({ timeout: 30000 });
		await expect(redact).toHaveCount(0);
	});
}

test("macOS dev builds can scan without an active plan", async ({ page }) => {
	const redact = await openEditor(page, "free");
	await redact.click();
	for (const name of ["Emails and phone numbers", "Faces"])
		await page.getByRole("checkbox", { name }).press("Space");
	await page.getByRole("button", { name: "Scan recording" }).click();
	await expect(page.getByRole("checkbox", { name: "Area 2" })).toBeVisible();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Choose areas to hide" })).toHaveCount(0);
	await expect(page.locator('[data-variant="annotation"]')).toHaveCount(0);
});

productionTest("free users can open Redact but must upgrade to scan", async ({ page }) => {
	const redact = await openEditor(page, "free");
	const trigger = page.locator(".editor-playback-redact");
	await expect(redact.locator("svg")).toHaveCount(0);
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await redact.click();
	const options = page.getByRole("dialog", { name: "Select what to mask" });
	await expect(options).toBeVisible();
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	await expect(page.getByRole("heading", { name: "Unlock Redact" })).toHaveCount(0);
	const emails = options.getByRole("checkbox", { name: "Emails and phone numbers" });
	await emails.press("Space");
	await expect(emails).toBeChecked();
	await expect(options.getByRole("button", { name: "Scan recording" })).toHaveCount(0);
	await options
		.getByRole("button", { name: "Upgrade to automatically redact sensitive data" })
		.click();
	await expect(page.getByRole("heading", { name: "Unlock Redact" })).toBeVisible();
	await expect(options).toHaveCount(0);
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await expect(page.locator("html")).not.toHaveAttribute("data-redact-scan");
});

productionTest(
	"a Desktop license unlocks Redact without a Cloud subscription",
	async ({ page }) => {
		const redact = await openEditor(page, "desktop");
		await expect(redact.locator("svg")).toHaveCount(0);
		await redact.click();
		await expect(page.getByRole("button", { name: "Scan recording" })).toBeVisible();
	},
);

productionTest(
	"Cloud subscribers can review multiple categories before a single undoable edit",
	async ({ page }) => {
		const redact = await openEditor(page, "cloud");
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		const items = page.locator('[data-variant="annotation"]');
		await expect(redact.locator("svg")).toHaveCount(0);
		await redact.click();
		await expect(button("Scan recording")).toBeDisabled();
		await expect(page.getByRole("checkbox", { name: "People and objects" })).toHaveCount(0);
		for (const name of ["Emails and phone numbers", "Faces"])
			await page.getByRole("checkbox", { name }).press("Space");
		await button("Scan recording").click();
		await expect(page.getByRole("checkbox", { name: "Area 2" })).toBeVisible();
		await expect(items).toHaveCount(0);
		await expect(button("Back")).toHaveCount(0);
		await button("Clear").click();
		await expect(button("Add masks")).toBeDisabled();
		await expect(page.getByRole("checkbox", { name: "Area 1" })).not.toBeChecked();
		await button("Select all").click();
		await button("Add masks").click();
		await expect(items).toHaveCount(1);
		await expect(items.first()).toHaveAttribute("data-start-ms", "400");
		await button("Skip Forward").click();
		const maskOverlays = page.locator("[data-annotation-id] [data-blur-redaction]");
		await expect(maskOverlays).toHaveCount(2);
		await expect(maskOverlays.first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(maskOverlays.first()).toHaveCSS("backdrop-filter", "none");
		const inspector = page.locator("aside");
		const styles = inspector.getByRole("grid", { name: "Mask style" });
		await expect(styles.getByRole("row", { name: "Solid" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(inspector.getByRole("slider", { name: /Blur Strength/ })).toHaveCount(0);
		await page.keyboard.press("Meta+z");
		await expect(items).toHaveCount(0);
		await page.keyboard.press("Meta+Shift+z");
		await expect(items).toHaveCount(1);
		await items.first().click();
		await button("Clear all masks").click();
		await expect(items).toHaveCount(0);
		await page.keyboard.press("Meta+z");
		await expect(items).toHaveCount(1);
	},
);
