import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("the last hovered block expands its track independently of selection", async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	const scroll = page.getByTestId("timeline-scroll");
	const clipRow = page.locator('[data-timeline-row="row-clip"]');
	const zoomRow = page.locator('[data-timeline-row="row-zoom"]');
	const zoom = page.locator('[data-variant="zoom"]');
	const annotation = page.locator('[data-variant="annotation"]');
	const annotationLabelParts = [
		annotation.locator(".timeline-block > div[title] > span"),
		annotation.locator(".timeline-block > div[title] > svg"),
	];
	const zoomLabelParts = [zoom.locator(".zoom-value"), zoom.locator(".zoom-icon")];
	await expect(clipRow).toBeVisible({ timeout: 20000 });
	const normalHeight = (await clipRow.boundingBox())!.height;
	const full = `${normalHeight}px`;
	const compact = `${normalHeight / 2}px`;
	await expect(zoomRow).toHaveCSS("height", full);
	await zoomRow.click({ position: { x: 250, y: 25 } });
	await scroll.click({ position: { x: 600, y: 5 } });
	await page.keyboard.press("a");
	// Creation itself expands the new block before any pointer enters it.
	await expect(annotation).toHaveCSS("height", full);
	await expect(clipRow).toHaveCSS("height", compact);
	await expect(zoomRow).toHaveCSS("height", compact);
	for (const part of annotationLabelParts) {
		await expect(part).toHaveCSS("scale", "1");
	}
	for (const part of zoomLabelParts) {
		await expect(part).toHaveCSS("scale", /^0\.7857/);
	}
	for (const part of [...annotationLabelParts, ...zoomLabelParts]) {
		await part.evaluate((node) => {
			node.addEventListener(
				"transitionstart",
				(event) => {
					if (event.propertyName === "scale") node.setAttribute("data-scale-started", "");
				},
				{ once: true },
			);
		});
	}

	await zoom.hover();
	await expect(annotation).toHaveAttribute("data-selected", "true");
	await expect(zoomRow).toHaveCSS("height", full);
	await expect(annotation).toHaveCSS("height", compact);
	for (const part of annotationLabelParts) {
		await expect(part).toHaveCSS("scale", /^0\.8571/);
		await expect(part).toHaveAttribute("data-scale-started", "");
	}
	for (const part of zoomLabelParts) {
		await expect(part).toHaveCSS("scale", "1");
		await expect(part).toHaveAttribute("data-scale-started", "");
	}
	await scroll.hover({ position: { x: 950, y: 5 } });
	await expect(zoom).toHaveAttribute("data-selected", "false");
	await expect(zoomRow).toHaveCSS("height", full);
	await page.locator('[data-variant="clip"]').hover();
	await expect(clipRow).toHaveCSS("height", full);
	await expect(zoomRow).toHaveCSS("height", compact);

	await page.emulateMedia({ reducedMotion: "reduce" });
	await zoomRow.hover({ position: { x: 5, y: 10 } });
	await expect(clipRow).toHaveCSS("height", full);
	await annotation.hover();
	expect(await annotation.evaluate((node) => node.offsetHeight)).toBe(normalHeight);
	for (const part of annotationLabelParts) {
		await expect(part).toHaveCSS("scale", "1");
		await expect(part).toHaveCSS("transition-duration", "0s");
	}
	await page.keyboard.press("Backspace");
	await expect(annotation).toHaveCount(0);
	await expect(zoomRow).toHaveCSS("height", full);
	await expect(clipRow).toHaveCSS("height", full);

	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	await page
		.locator('[data-slot="switch"]')
		.filter({
			has: page.getByRole("switch", { name: "Show", exact: true }),
		})
		.locator('[data-slot="switch-control"]')
		.click();
	await scroll.click({ position: { x: 600, y: 5 } });
	await page.keyboard.press("a");
	await annotation.hover();
	await expect(clipRow).toHaveCSS("height", compact);
	const target = page.locator("[data-caption-add-target]").first();
	await target.hover({ position: { x: 100, y: 8 } });
	await expect(clipRow).toHaveCSS("height", full);
	await target.click({ position: { x: 100, y: 8 } });
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(1);
});

test("zoom hover, adaptive lanes, clip edges, keyboard zoom and playhead", async ({ page }) => {
	test.setTimeout(90000);
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	const clip = page.locator('[data-variant="clip"]');
	await expect(clip.locator("img").first()).toBeVisible({ timeout: 20000 });
	const scroll = page.getByTestId("timeline-scroll");
	const zoomRow = page.locator('[data-timeline-row="row-zoom"]');
	const clipRow = page.locator('[data-timeline-row="row-clip"]');
	for (const height of [800, 1000]) {
		await page.setViewportSize({ width: 1440, height });
		expect(
			await scroll.evaluate((el) => el.scrollHeight - el.clientHeight),
		).toBeLessThanOrEqual(1);
	}
	expect((await zoomRow.boundingBox())!.height).toBe((await clipRow.boundingBox())!.height);
	await zoomRow.hover({ position: { x: 250, y: 25 } });
	await expect(page.getByTestId("timeline-add-preview")).toBeVisible();
	const hoverPreview = (await page
		.getByTestId("timeline-add-preview")
		.locator(":scope > div")
		.boundingBox())!;
	await zoomRow.click({ position: { x: 250, y: 25 } });
	const zoom = page.locator('[data-variant="zoom"]');
	await expect(zoom).toHaveCount(1);
	expect((await zoom.boundingBox())!.width).toBeCloseTo(hoverPreview.width, 0);
	await expect(zoom.locator(".timeline-block")).toHaveCSS(
		"background-image",
		/^linear-gradient\(/,
	);
	const normalHeight = (await zoomRow.boundingBox())!.height;
	await scroll.click({ position: { x: 600, y: 5 } });
	await page.keyboard.press("a");
	const annotation = page.locator('[data-variant="annotation"]');
	await expect(annotation).toHaveCount(1);
	const full = `${normalHeight}px`;
	const compact = `${normalHeight / 2}px`;
	await annotation.hover();
	await expect(annotation).toHaveCSS("height", full);
	await expect(clipRow).toHaveCSS("height", compact);
	await expect(zoomRow).toHaveCSS("height", compact);
	const annotationBox = (await annotation.boundingBox())!;
	const zoomBox = (await zoomRow.boundingBox())!;
	const scrollBox = (await scroll.boundingBox())!;
	expect(annotationBox.y).toBeGreaterThanOrEqual(zoomBox.y + zoomBox.height);
	expect(annotationBox.y + annotationBox.height).toBeLessThanOrEqual(
		scrollBox.y + scrollBox.height,
	);
	for (const height of [800, 1000]) {
		await page.setViewportSize({ width: 1440, height });
		expect(
			await scroll.evaluate((el) => el.scrollHeight - el.clientHeight),
		).toBeLessThanOrEqual(1);
	}
	await expect(annotation.locator(".timeline-block")).toHaveCSS("background-image", "none");
	await clip.hover();
	await expect(clipRow).toHaveCSS("height", full);
	await expect(zoomRow).toHaveCSS("height", compact);

	// Clip grips are decoration outside the true clip boundaries.
	const block = clip.locator(".timeline-block");
	const blockBox = (await block.boundingBox())!;
	expect((await clip.getByTitle("Resize left").boundingBox())!.x + 4).toBeLessThan(blockBox.x);
	expect((await clip.getByTitle("Resize right").boundingBox())!.x).toBeGreaterThan(
		blockBox.x + blockBox.width,
	);
	const before = (await clip.boundingBox())!;
	const beforeLabel = await clip.getAttribute("aria-label");
	const startMs = await clip.getAttribute("data-start-ms");
	await page.mouse.move(before.x + before.width - 2, before.y + before.height / 2);
	await page.mouse.down();
	await page.mouse.move(before.x + before.width - 90, before.y + before.height / 2, {
		steps: 10,
	});
	await page.mouse.up();
	await expect(clip).not.toHaveAttribute("aria-label", beforeLabel!);
	await expect(clip).toHaveAttribute("data-start-ms", startMs!);
	await expect.poll(async () => (await clip.boundingBox())!.x).toBeCloseTo(before.x, 0);
	const slider = page.getByRole("slider", { name: "Zoom Timeline" });
	await slider.press("Home");
	await expect(slider).toHaveAttribute("aria-valuenow", "0");
	await slider.press("PageUp");
	await expect(slider).toHaveAttribute("aria-valuenow", "10");
	await slider.press("Home");
	await expect(slider).toHaveAttribute("aria-valuenow", "0");
	const cap = page.getByTestId("playhead-cap");
	await cap.hover();
	await expect(cap).toHaveCSS("width", "68px");
	await expect(cap.locator("span")).toHaveCSS("opacity", "1");
	await expect(page.getByTestId("timeline-playhead").locator(":scope > div")).toHaveCSS(
		"box-shadow",
		"none",
	);
	const timestamps = page.getByTestId("timeline-ruler").getByText(/^\d+:\d{2}/);
	await expect.poll(() => timestamps.count()).toBeGreaterThan(1);
	await page.screenshot({ path: "test-results/timeline-redesign.png", animations: "disabled" });
	await page.mouse.move(600, 200);
	await expect(cap).toHaveCSS("width", "16px");
	// Removing the third lane restores full zoom height.
	await annotation.click();
	await page.getByRole("button", { name: "Delete Annotation", exact: true }).click();
	await expect(annotation).toHaveCount(0);
	await expect(zoomRow).toHaveCSS("height", full);
	await expect(clipRow).toHaveCSS("height", full);
});
