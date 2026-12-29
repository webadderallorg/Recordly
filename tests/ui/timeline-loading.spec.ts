import { expect, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

test("editor keeps its wireframe up while the preview and timeline prepare", async ({ page }) => {
	await installDesktopBridge(page);
	let release!: () => void;
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/tests/ui/fixtures/preview.mp4*", async (route) => {
		await pending;
		await route.continue();
	});
	try {
		await page.goto("/?windowType=editor", { waitUntil: "domcontentloaded" });
		const timeline = page.locator("[data-timeline-panel]");
		const editorWireframe = page.getByRole("status", { name: "Loading editor" });
		await expect(editorWireframe).toBeVisible({ timeout: 20000 });
		await expect(page.getByRole("button", { name: "Home", exact: true })).toHaveCount(0);
		const loading = editorWireframe.locator("[data-loading-timeline]");
		await expect(loading).toBeVisible({ timeout: 20000 });
		await expect(loading).toHaveAttribute("aria-busy", "true");
		await expect(loading.locator(".skeleton")).toHaveCount(4);
		const wireframeBounds = (await loading.boundingBox())!;
		await expect(page.getByText("No Video Loaded", { exact: true })).toHaveCount(0);
		await expect(page.getByText("Drag and drop a video to start editing")).toHaveCount(0);
		await page.screenshot({ path: "test-results/timeline-metadata-loading.png" });

		release();
		await expect(timeline.getByTestId("timeline-scroll")).toBeVisible({ timeout: 20000 });
		await expect(editorWireframe).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
		await expect(timeline.locator('[data-variant="clip"]')).not.toHaveCount(0);
		const liveBounds = (await timeline.boundingBox())!;
		for (const dimension of ["x", "y", "width", "height"] as const) {
			expect(Math.abs(wireframeBounds[dimension] - liveBounds[dimension])).toBeLessThan(2);
		}
	} finally {
		release();
	}
});
