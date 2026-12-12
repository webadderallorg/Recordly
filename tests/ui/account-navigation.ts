import type { Page } from "@playwright/test";

export async function openHomeAccount(page: Page) {
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	if (!(await home.isVisible())) {
		await page.getByRole("button", { name: "Home", exact: true }).click();
	}
	await home.getByRole("button", { name: "Recordly account", exact: true }).click();
}

export async function resumeEditorFromHome(page: Page) {
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	await home.getByRole("button", { name: /^Resume / }).click();
	await home.waitFor({ state: "hidden" });
}
