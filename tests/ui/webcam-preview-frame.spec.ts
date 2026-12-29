import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";
import { readPreviewFeather } from "./webcam-feather-probe";

test("webcam preview frame choices persist and inline crop updates immediately", async ({
	page,
}, testInfo) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentRecordingSession = async () => ({
			success: true,
			session: {
				videoPath: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
				webcamPath: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
				timeOffsetMs: 0,
			},
		});
		const set = window.electronAPI.setAppSetting;
		window.electronAPI.setAppSetting = (key, value) => {
			if (key === "recordly.editor.preferences.v2")
				document.documentElement.dataset.webcamPreferences = JSON.stringify(
					(value as { webcam: unknown }).webcam,
				);
			return set(key, value);
		};
	});
	await page.goto("/?windowType=editor");
	await expect(page.locator(".editor-preview-frame")).toHaveClass(/loading-content-enter/, {
		timeout: 20000,
	});
	await page.getByRole("radio", { name: "Webcam", exact: true }).click();
	const choices = page.getByRole("grid", { name: "Frame", exact: true });
	const soft = choices.getByRole("row", { name: "Soft blur", exact: true });
	const standard = choices.getByRole("row", { name: "Standard", exact: true });
	const hide = choices.getByRole("row", { name: "Hide", exact: true });
	const hideLabel = (await hide.getByText("Hide", { exact: true }).boundingBox())!;
	const standardLabel = (await standard.getByText("Standard", { exact: true }).boundingBox())!;
	expect(hideLabel.y).toBeCloseTo(standardLabel.y, 1);
	const layer = page.locator("[data-webcam-motion-blur]");
	const bubble = page.locator("[data-webcam-overlay]");
	await expect(soft).toHaveAttribute("aria-selected", "true");
	await expect(layer).toBeVisible();
	await standard.click();
	await expect(layer).toBeHidden();
	await expect(bubble).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					JSON.parse(document.documentElement.dataset.webcamPreferences ?? "{}")
						.previewFrame,
			),
		)
		.toBe("standard");
	await hide.click();
	await expect(bubble).toBeHidden();
	await expect
		.poll(() =>
			page.evaluate(() =>
				JSON.parse(document.documentElement.dataset.webcamPreferences ?? "{}"),
			),
		)
		.toMatchObject({ enabled: false, previewFrame: "standard" });
	await page.getByRole("radio", { name: "Scene", exact: true }).click();
	await page.getByRole("radio", { name: "Webcam", exact: true }).click();
	await expect(hide).toHaveAttribute("aria-selected", "true");
	await soft.click();
	await expect(layer).toBeVisible();
	await expect(bubble).toHaveAttribute("data-webcam-ready", "true");
	await expect
		.poll(() => page.evaluate(readPreviewFeather))
		.toEqual({
			transparentEdge: true,
			opaqueCenter: true,
			gradualFade: true,
		});
	await choices.screenshot({
		path: testInfo.outputPath("webcam-frame-selector.png"),
		animations: "disabled",
	});
	const crop = page.locator("[data-webcam-crop-control]");
	const handle = crop.getByRole("button", {
		name: "Resize webcam crop from bottom right",
		exact: true,
	});
	await handle.focus();
	await expect.poll(() => crop.evaluate((element) => element.scrollTop)).toBe(0);
	await handle.press("ArrowLeft");
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					JSON.parse(document.documentElement.dataset.webcamPreferences ?? "{}")
						.cropRegion?.width,
			),
		)
		.toBeCloseTo(0.99, 5);
	const selection = crop.getByLabel("Move webcam crop", { exact: true });
	const selectionOffset = () =>
		selection.evaluate((element) => {
			const bounds = element.getBoundingClientRect();
			const parent = element.parentElement!.getBoundingClientRect();
			return { x: bounds.x - parent.x, y: bounds.y - parent.y };
		});
	const opposite = await selectionOffset();
	const corner = (await handle.boundingBox())!;
	const x = corner.x + corner.width / 2 - 3;
	const y = corner.y + corner.height / 2 - 3;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x - 20, y - 14, { steps: 6 });
	await page.mouse.up();
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					JSON.parse(document.documentElement.dataset.webcamPreferences ?? "{}")
						.cropRegion?.width,
			),
		)
		.toBeLessThan(0.99);
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					JSON.parse(document.documentElement.dataset.webcamPreferences ?? "{}")
						.cropRegion?.height,
			),
		)
		.toBeLessThan(1);
	const resized = await selectionOffset();
	expect(Math.abs(resized.x - opposite.x)).toBeLessThan(1);
	expect(Math.abs(resized.y - opposite.y)).toBeLessThan(1);
	for (const name of ["Cancel", "Done", "Reset"])
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
});
