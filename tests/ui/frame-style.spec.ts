import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test.setTimeout(90_000);

async function openEditor(page: Page) {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getAppSetting = (name) =>
			name === "recordly.onboarding.v1.seen"
				? true
				: JSON.parse(localStorage.getItem(name) ?? "null");
		window.electronAPI.setAppSetting = (name, value) => {
			localStorage.setItem(name, JSON.stringify(value));
			return true;
		};
	});
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("slider", { name: "Shadow", exact: true })).toBeVisible({
		timeout: 20_000,
	});
}

test("the selected frame style is kept in editor preferences", async ({ page }) => {
	await openEditor(page);
	const style = (name: string) => page.getByRole("row", { name, exact: true });
	await expect(style("Default")).toHaveAttribute("aria-selected", "true");

	for (const [name, value] of [
		["Glass Light", "glass-light"],
		["Glass Dark", "glass-dark"],
		["Outline", "outline"],
		["Border", "border"],
		["Border Dark", "border-dark"],
		["Default", "default"],
	] as const) {
		await style(name).click();
		await expect(style(name)).toHaveAttribute("aria-selected", "true");
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						JSON.parse(localStorage.getItem("recordly.editor.preferences.v2") ?? "{}")
							.frameStyle,
				),
			)
			.toBe(value);
	}
});
