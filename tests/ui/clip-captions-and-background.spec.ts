import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("a seam too narrow for Transitions still shows the shared trim handle", async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.loadCurrentProjectFile = async () => ({
			success: true,
			path: "/projects/short-clip.recordly",
			project: {
				version: 2,
				videoPath: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
				editor: {
					clipRegions: [
						{ id: "short", startMs: 0, endMs: 90, speed: 1 },
						{ id: "long", startMs: 90, endMs: 6000, speed: 1 },
					],
				},
			},
		});
	});
	await page.goto("/?windowType=editor");
	const seam = page.getByTestId("clip-seam-grip");
	const clip = page.locator('[data-variant="clip"]').filter({ has: seam });
	await expect(seam).toHaveCount(1, { timeout: 20000 });
	await expect(seam.getByRole("button", { name: "Transitions" })).toHaveCount(0);
	const marker = clip.locator("[data-clip-trim-marker]");
	await expect(marker).toBeVisible();
	await expect(marker).toHaveCSS("opacity", "1");
	const gap = await seam.evaluate((element) => element.getBoundingClientRect().toJSON());
	const grip = (await marker.boundingBox())!;
	expect(grip.x).toBeGreaterThanOrEqual(gap.x);
	expect(grip.x + grip.width).toBeLessThanOrEqual(gap.x + gap.width + 1);
});

test("split clips share one grip and captions live inside the filmstrip", async ({ page }) => {
	test.setTimeout(120000);
	page.setDefaultTimeout(10000);
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor", { waitUntil: "domcontentloaded", timeout: 45000 });
	const clips = page.locator('[data-variant="clip"]');
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 45000 });
	await expect(clips).toHaveCount(1);
	await expect(clips.first()).toHaveAttribute("data-end-ms", "6000");
	const scroll = page.getByTestId("timeline-scroll");
	const clipRow = page.locator('[data-timeline-row="row-clip"]');
	const rowBox = (await clipRow.boundingBox())!;
	const cap = (await page.getByTestId("playhead-cap").boundingBox())!;
	const capY = cap.y + cap.height / 2;
	await page.mouse.move(cap.x + cap.width / 2, capY);
	await page.mouse.down();
	await page.mouse.move(rowBox.x + rowBox.width / 2, capY, { steps: 6 });
	await page.mouse.up();
	await expect
		.poll(() => page.getByTestId("playhead-cap").getAttribute("aria-label"))
		.toBe("Playhead 3.0s");
	await page.getByRole("button", { name: /^Split Clip \(/ }).click();
	await expect(clips).toHaveCount(2);
	const first = clips.nth(0),
		second = clips.nth(1);
	const left = (await first.locator(".timeline-block").boundingBox())!;
	const right = (await second.locator(".timeline-block").boundingBox())!;
	expect(right.x - left.x - left.width).toBeCloseTo(24, 0);
	const seamGrip = page.getByTestId("clip-seam-grip");
	await expect(seamGrip).toHaveCount(1);
	await expect(first.getByTitle("Resize right")).toBeHidden();
	await expect(second.getByTitle("Resize left")).toBeVisible();
	const grip = (await seamGrip.boundingBox())!;
	expect(
		Math.abs(grip.x + grip.width / 2 - (left.x + left.width + right.x) / 2),
	).toBeLessThanOrEqual(1);
	await scroll.focus();
	await expect(scroll).toHaveCSS("outline-style", "none");
	await expect(scroll).toHaveCSS("box-shadow", "none");
	// Seeking anywhere in the decorative split gutter lands on the cut and
	// draws the playhead at the next clip, never over its shared grip.
	await page.mouse.click(left.x + left.width + 3, rowBox.y - 8);
	await expect(page.getByTestId("playhead-cap")).toHaveAttribute("aria-label", "Playhead 3.0s");
	await expect
		.poll(
			async () =>
				(await page.getByTestId("timeline-playhead").locator(":scope > div").boundingBox())!
					.x,
		)
		.toBeCloseTo(right.x, 0);
	await second.click({ position: { x: 2, y: 20 } });
	const savedStart = Number(await second.getAttribute("data-start-ms"));
	expect(Number(await first.getAttribute("data-start-ms"))).toBe(0);
	expect(Number(await first.getAttribute("data-end-ms"))).toBe(savedStart);
	expect(Number(await second.getAttribute("data-end-ms"))).toBe(6000);

	const transitions = seamGrip.getByRole("button", { name: "Transitions" });
	const transitionHeading = page.getByRole("heading", { name: "Transitions", exact: true });
	await transitions.press("Space");
	await expect(transitionHeading).toBeVisible();
	await transitionHeading.click();
	await expect(transitionHeading).toBeVisible();
	await page.mouse.click(left.x + left.width + 3, rowBox.y - 8);
	await expect(transitionHeading).toBeHidden();
	await expect(page.getByTestId("playhead-cap")).toHaveAttribute("aria-label", "Playhead 3.0s");
	await transitions.click();
	await expect(transitionHeading).toBeVisible();
	await page.locator(".editor-preview-frame").click();
	await expect(transitionHeading).toBeHidden();
	await expect(page.getByRole("radio", { name: "Scene", exact: true })).toBeChecked();
	const transitionButton = (await transitions.boundingBox())!;
	const transitionX = transitionButton.x + transitionButton.width / 2;
	const transitionY = transitionButton.y + transitionButton.height / 2;
	await page.mouse.move(transitionX, transitionY);
	await page.mouse.down();
	await page.mouse.move(transitionX + 28, transitionY, { steps: 6 });
	await page.mouse.up();
	await expect(second).toHaveAttribute("data-end-ms", "6000");

	// The shared grip starts a trim without a gutter-size jump in timing.
	const gripX = grip.x + grip.width / 2;
	const trimHandle = (await second.locator('[data-clip-grab="start"]').boundingBox())!;
	const gripY = trimHandle.y + 2;
	await page.mouse.move(gripX, gripY);
	await page.mouse.down();
	await page.mouse.move(gripX + 30, gripY, { steps: 8 });
	await page.mouse.up();
	await expect
		.poll(async () => 6000 - Number(await second.getAttribute("data-end-ms")))
		.toBeCloseTo((30 / rowBox.width) * 6000, -1);

	await expect(second).toHaveAttribute("data-start-ms", String(savedStart));
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	const showCaptions = page.getByRole("switch", { name: "Show", exact: true });
	await page
		.locator('[data-slot="switch"]')
		.filter({ has: showCaptions })
		.locator('[data-slot="switch-control"]')
		.click({ timeout: 10000 });
	await expect(showCaptions).toBeChecked();
	const strip = page.locator("[data-caption-add-target]").first();
	await strip.click({ position: { x: 100, y: 8 } });
	const caption = page.locator('[data-variant="caption"]');
	await expect(caption).toHaveCount(1);
	const text = page.getByRole("textbox", { name: "Text", exact: true });
	const captionText = "And this is what the caption looks like inside a clip";
	await text.fill(captionText);
	await text.press("Enter");
	await expect(caption).toHaveText(captionText);
	const label = caption.locator("span.truncate");
	await expect(label).toHaveCSS("text-overflow", "ellipsis");
	// A wide block must display the entire cue, including text beyond character 24.
	await expect
		.poll(() => label.evaluate((node) => node.scrollWidth - node.clientWidth))
		.toBeLessThanOrEqual(1);
	// A longer cue uses the available block width, with only CSS adding an ellipsis.
	await text.fill(`${captionText} — ${captionText}`);
	await text.press("Enter");
	await expect(caption).toHaveText(`${captionText} — ${captionText}`);
	await expect
		.poll(() => label.evaluate((node) => node.scrollWidth - node.clientWidth))
		.toBeGreaterThan(1);
	const availableTextWidth = await label.evaluate((node) => ({
		text: node.clientWidth,
		block: node.closest(".timeline-block")!.clientWidth,
	}));
	expect(availableTextWidth.block - availableTextWidth.text).toBeLessThanOrEqual(20);
	await text.fill(captionText);
	await text.press("Enter");
	const captionBox = (await caption.boundingBox())!;
	const clipBox = (await first.locator(".timeline-block").boundingBox())!;
	expect(captionBox.y).toBeGreaterThan(clipBox.y);
	expect(captionBox.y + captionBox.height).toBeLessThanOrEqual(clipBox.y + clipBox.height);
	expect((await page.locator('[data-timeline-row="row-zoom"]').boundingBox())!.height).toBe(64);
	expect(await scroll.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
	const captionStart = Number(await caption.getAttribute("data-start-ms"));
	const captionDuration = Number(await caption.getAttribute("data-end-ms")) - captionStart;
	await page.mouse.move(
		captionBox.x + captionBox.width / 2,
		captionBox.y + captionBox.height / 2,
	);
	await page.mouse.down();
	await page.mouse.move(
		captionBox.x + captionBox.width / 2 + 24,
		captionBox.y + captionBox.height / 2,
		{ steps: 8 },
	);
	await page.mouse.up();
	await expect
		.poll(async () => Number(await caption.getAttribute("data-start-ms")) - captionStart)
		.toBeCloseTo((24 / rowBox.width) * 6000, -1);
	expect(
		Number(await caption.getAttribute("data-end-ms")) -
			Number(await caption.getAttribute("data-start-ms")),
	).toBeCloseTo(captionDuration, 0);
	await page.screenshot({ path: "test-results/embedded-captions.png", animations: "disabled" });
});

test("background swaps use the section fade without sliding or overlapping panels", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-background-panel="image"]')).toBeVisible({ timeout: 20000 });
	for (const name of ["Colors", "Video", "Image"]) {
		await page.getByRole("row", { name, exact: true }).click();
		const panel = page.locator("[data-background-panel]");
		await expect(panel).toHaveCount(1);
		await expect(panel).toHaveAttribute("data-background-panel", name.toLowerCase());
		await expect(panel).toHaveCSS("transform", "none");
		await expect(panel).toHaveCSS("animation-name", "motion-enter");
	}
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.getByRole("row", { name: "Colors", exact: true }).click();
	await expect(page.locator('[data-background-panel="colors"]')).toHaveCSS(
		"animation-name",
		"none",
	);
});
