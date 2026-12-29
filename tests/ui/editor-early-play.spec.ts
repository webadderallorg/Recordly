import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

for (const action of ["play", "cancel", "switch"] as const) {
	test(`editor Play before preview transport is mounted: ${action}`, async ({ page }) => {
		test.setTimeout(60_000);
		await installDesktopBridge(page);
		if (action === "switch") {
			await installDesktopBridgeOverrides(page, () => {
				window.electronAPI.listProjectFiles = async () => ({
					success: true,
					entries: [
						{
							path: "/projects/second.recordly",
							name: "Second project",
							updatedAt: Date.now(),
							thumbnailPath: null,
							isCurrent: false,
							isInProjectsDirectory: true,
						},
					],
				});
				window.electronAPI.openProjectFileAtPath = async (path) => ({
					success: true,
					path,
					project: {
						version: 2,
						videoPath: `${location.origin}/tests/ui/fixtures/filmstrip.mp4`,
						editor: {},
					},
				});
			});
		}
		// Hold only the notification to the preview. The real decoder, timeline,
		// renderer and button all run, but Play reliably beats transport setup.
		await page.addInitScript(() => {
			const gate = new AbortController();
			for (const event of ["loadeddata", "canplay", "seeked"]) {
				document.addEventListener(
					event,
					(e) => {
						if (
							e.target instanceof HTMLVideoElement &&
							e.target.matches(
								'.editor-preview-frame video[src*="fixtures/preview.mp4"]',
							)
						) {
							e.stopImmediatePropagation();
						}
					},
					{ capture: true, signal: gate.signal },
				);
			}
			window.addEventListener("release-preview", () => gate.abort(), { once: true });
		});
		await page.goto("/?windowType=editor");
		const frame = page.locator(".editor-preview-frame");
		const source = frame.locator('video[src*="fixtures/preview.mp4"]');
		const button = page.locator("[data-playback-toggle]");
		await expect
			.poll(() => source.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 })
			.toBeGreaterThanOrEqual(2);
		await button.click();
		await expect(frame).not.toHaveClass(/loading-content-enter/);
		await expect(button).toHaveAttribute("aria-label", "Play");
		await expect(source).toHaveJSProperty("paused", true);
		if (action === "cancel") await page.keyboard.press("Space");
		if (action === "switch") {
			await page.getByRole("button", { name: "Home", exact: true }).click();
			await page.getByRole("button", { name: "Second project", exact: true }).click();
			await expect(frame.locator('video[src*="fixtures/filmstrip.mp4"]')).toBeAttached();
		} else {
			await source.evaluate((video) => {
				window.dispatchEvent(new Event("release-preview"));
				video.dispatchEvent(new Event("canplay"));
			});
		}
		await expect(frame).toHaveClass(/loading-content-enter/, { timeout: 15_000 });
		if (action === "play") {
			await expect
				.poll(() =>
					source.evaluate((v: HTMLVideoElement) => (v.paused ? 0 : v.currentTime)),
				)
				.toBeGreaterThan(0.1);
			await expect(button).toHaveAttribute("aria-label", "Pause");
		} else {
			await expect(button).toHaveAttribute("aria-label", "Play");
			await expect(frame.locator('video[src*="fixtures/"]')).toHaveJSProperty("paused", true);
		}
	});
}
