import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("annotations retain all type choices while the separate toolbar is hidden", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20000 });
	await expect(page.getByRole("toolbar", { name: "Annotation tools" })).toHaveCount(0);
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: "Annotation", exact: true }).click();
	const inspector = page.locator("aside");
	const picker = inspector.getByRole("grid", { name: "Annotation type" });
	await expect(picker).toBeVisible();
	const text = inspector.getByRole("textbox").first();
	await text.fill("Keep this annotation text");
	await text.press("Tab");
	for (const label of ["Text", "Image", "Arrow", "Mask"]) {
		await expect(picker.getByRole("row", { name: label, exact: true })).toBeVisible();
	}
	await picker.getByRole("row", { name: "Image", exact: true }).click();
	await expect(
		inspector.getByRole("button", { name: "Upload Image", exact: true }),
	).toBeVisible();
	const block = page.locator('[data-variant="annotation"] .timeline-block');
	const label = block.getByText("Image", { exact: true });
	await expect(label).toBeVisible();
	const checkAlignment = async () => {
		await expect
			.poll(async () => {
				const bounds = await block.boundingBox();
				const parts = await Promise.all([
					label.boundingBox(),
					block.locator("svg").boundingBox(),
				]);
				return (
					bounds &&
					parts.every(
						(part) =>
							part &&
							part.height <= bounds.height &&
							Math.abs(part.y + part.height / 2 - bounds.y - bounds.height / 2) < 1,
					)
				);
			})
			.toBe(true);
	};
	await block.hover();
	await expect.poll(async () => (await block.boundingBox())?.height).toBeGreaterThan(34);
	await checkAlignment();
	await page.locator('[data-variant="clip"]').first().hover();
	await expect.poll(async () => (await block.boundingBox())?.height).toBeLessThan(34);
	await checkAlignment();
	await picker.getByRole("row", { name: "Arrow", exact: true }).click();
	await expect(inspector.getByText("Arrow Direction", { exact: true })).toBeVisible();
	await picker.getByRole("row", { name: "Mask", exact: true }).click();
	await expect(
		inspector.getByRole("slider", { name: "Blur Strength: 20", exact: true }),
	).toBeVisible();
	const styles = inspector.getByRole("grid", { name: "Mask style" });
	await styles.getByRole("row", { name: "Solid" }).click();
	await expect(inspector.getByText("Mask color", { exact: true })).toBeVisible();
	await styles.getByRole("row", { name: "Pixelate" }).click();
	await expect(inspector.getByRole("slider", { name: /Pixel/i })).toBeVisible();
	await picker.getByRole("row", { name: "Text", exact: true }).click();
	await expect(inspector.getByRole("textbox").first()).toHaveValue("Keep this annotation text");
	await expect(page.locator('[data-variant="annotation"]')).toHaveCount(1);
	await page.screenshot({
		path: "test-results/annotation-types-restored.png",
		animations: "disabled",
	});
});
