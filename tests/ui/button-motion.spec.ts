import { expect, type Locator, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

async function surfaceShift(control: Locator) {
	return control.evaluate((element) => {
		const style = getComputedStyle(element, "::before");
		if (style.backgroundColor === "rgba(0, 0, 0, 0)") return 0;
		return Number.parseFloat(style.translate) || 0;
	});
}

test("header actions and background choices track the pointer without moving hit areas", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const choices = page.getByRole("grid", { name: "Background", exact: true });
	await expect(choices).toBeVisible({ timeout: 20000 });
	const start = page.locator(".editor-header-start");
	const title = start.getByRole("button", { name: "Rename project" });
	const highlight = start.locator(".sliding-highlight");
	await start.getByRole("button", { name: "Home" }).hover();
	await expect(highlight).toHaveAttribute("data-visible", "");
	await title.hover();
	await expect(highlight).toHaveCSS("opacity", "0");
	await expect(title).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await title.click();
	await page.getByRole("textbox", { name: "Project name" }).press("Escape");
	await expect(title).toBeFocused();
	await expect(highlight).toHaveCSS("opacity", "0");
	const header = page.locator(".editor-header-end");
	const publish = header.getByRole("button", { name: "Publish", exact: true });
	for (const control of [
		header.getByRole("button", { name: /^Upgrade/ }),
		publish,
		...["Saved", "Video", "Colors", "Web"].map((name) =>
			choices.getByRole("row", { name, exact: true }),
		),
	]) {
		const bounds = (await control.boundingBox())!;
		await control.hover({ position: { x: 5, y: bounds.height / 2 } });
		await expect.poll(() => surfaceShift(control)).toBeLessThan(-1);
		await control.hover({ position: { x: bounds.width - 5, y: bounds.height / 2 } });
		await expect.poll(() => surfaceShift(control)).toBeGreaterThan(1);
		expect(await control.boundingBox()).toEqual(bounds);
	}
	const image = choices.getByRole("row", { name: "Image", exact: true });
	await image.hover({ position: { x: 6, y: 14 } });
	const selected = choices.locator("..").locator(".sliding-highlight[data-selection]");
	await expect
		.poll(() =>
			selected.evaluate((el) => Number.parseFloat(getComputedStyle(el).translate) || 0),
		)
		.toBeLessThan(-1);
	expect(await surfaceShift(image)).toBe(0);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(selected).toHaveCSS("translate", "none");
	await publish.hover({ position: { x: 5, y: 12 } });
	expect(await surfaceShift(publish)).toBe(0);
});
