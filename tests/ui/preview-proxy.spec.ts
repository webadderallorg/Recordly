import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("proxy playback keeps timeline position, saved media and original export resolution", async ({
	page,
}) => {
	test.setTimeout(180_000);

	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		// Both fixtures are six seconds at 16:9. Use the smaller one as a cache hit.
		const source = location.origin + "/tests/ui/fixtures/preview.mp4";
		const proxy = location.origin + "/tests/ui/fixtures/filmstrip.mp4";
		const path = "/projects/Screen.recordly";
		const project = {
			version: 2,
			projectId: "screen",
			videoPath: source,
			editor: {
				clipRegions: [
					{ id: "screen", startMs: 0, endMs: 6000, sourceStartMs: 0, speed: 1 },
				],
				webcam: { enabled: true, sourcePath: source + "?camera" },
			},
		};
		window.electronAPI.loadCurrentProjectFile = async () => ({
			success: true,
			path,
			project: JSON.parse(sessionStorage.getItem("saved-project") || "null") ?? project,
		});
		window.electronAPI.saveProjectFile = async (data) => {
			sessionStorage.setItem("saved-project", JSON.stringify(data));
			return { success: true, path, projectId: "screen" };
		};
		window.electronAPI.openPreviewProxy = async (sourceUrl, regenerate, profile) => {
			const requests = JSON.parse(sessionStorage.getItem("proxy-requests") || "[]");
			requests.push({
				sourceUrl,
				regenerate: Boolean(regenerate),
				profile: profile ?? "720p",
			});
			sessionStorage.setItem("proxy-requests", JSON.stringify(requests));
			return { id: "cached", sourceUrl, url: proxy + new URL(sourceUrl).search };
		};
		window.electronAPI.writePreviewProxy = async () => {
			throw new Error("unexpected cache write");
		};
		window.electronAPI.finishPreviewProxy = async () => {
			throw new Error("unexpected cache commit");
		};
		window.electronAPI.nativeVideoExportStart = async ({ width, height }) => {
			document.documentElement.dataset.encoding = width + "x" + height;
			return { success: true, sessionId: "encoder" };
		};
		// Stop at the encoder boundary after reading the export sources.
		window.electronAPI.nativeVideoExportWriteFrame = () => new Promise(() => undefined);
		window.electronAPI.nativeVideoExportWriteFrames = () => new Promise(() => undefined);
	});
	await page.goto("/?windowType=editor", { waitUntil: "domcontentloaded" });

	const proxyMenu = page.getByRole("button", { name: "Proxy", exact: true });
	const prepare = page.getByRole("button", { name: "Prepare preview proxies" });
	const original = page.locator('video[src$="preview.mp4"]');
	const proxy = page.locator('video[src$="filmstrip.mp4"]');
	const webcam = page.locator("[data-webcam-overlay] video");
	const playhead = page.getByTestId("playhead-cap");
	await expect(proxyMenu).toBeEnabled({ timeout: 60000 });
	await expect(original).toHaveCount(1);
	const row = (await page.locator('[data-timeline-row="row-clip"]').boundingBox())!;
	await page.mouse.click(row.x + row.width / 2, row.y - 8);
	await expect(playhead).toHaveAttribute("aria-label", "Playhead 3.0s");
	// One click prepares and switches the paused preview at the same playhead.
	await proxyMenu.click();
	await expect(page.getByText("Original · 640 × 360", { exact: true }).first()).toBeVisible();
	const dialog = page.getByRole("dialog", { name: "Proxy" });
	await dialog.getByRole("button", { name: /540p.*Fast/ }).click();
	// Webcam is not prepared unless selected. Turning it back on later only prepares that source.
	await dialog.getByRole("checkbox", { name: "Webcam", exact: true }).press("Space");
	await prepare.click();
	await expect
		.poll(
			() =>
				proxy.evaluateAll((elements) => {
					const video = elements[0] as HTMLVideoElement | undefined;
					return video
						? [
								video.videoWidth,
								video.paused,
								Math.round(video.currentTime * 100) / 100,
							]
						: [];
				}),
			{ timeout: 20000 },
		)
		.toEqual([320, true, 3]);
	await expect(webcam).toHaveAttribute("src", /preview\.mp4\?camera/);
	const requestsBeforeWebcam = await page.evaluate(() =>
		JSON.parse(sessionStorage.getItem("proxy-requests")!),
	);
	expect(requestsBeforeWebcam).toEqual([
		{ sourceUrl: expect.stringMatching(/preview\.mp4$/), regenerate: false, profile: "540p" },
	]);
	await proxyMenu.click();
	await dialog.getByRole("checkbox", { name: "Webcam", exact: true }).press("Space");
	await prepare.click();
	await expect(webcam).toHaveAttribute("src", /filmstrip\.mp4\?camera/);
	const requestsAfterWebcam = await page.evaluate(() =>
		JSON.parse(sessionStorage.getItem("proxy-requests")!),
	);
	expect(requestsAfterWebcam).toEqual([
		...requestsBeforeWebcam,
		{
			sourceUrl: expect.stringMatching(/preview\.mp4\?camera$/),
			regenerate: false,
			profile: "540p",
		},
	]);
	await expect(playhead).toHaveAttribute("aria-label", "Playhead 3.0s");
	await page.getByRole("button", { name: /^Split Clip \(/ }).click();
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					JSON.parse(sessionStorage.getItem("saved-project") || "null")?.editor
						.clipRegions.length,
			),
		)
		.toBe(2);
	const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("saved-project")!));
	expect(saved.videoPath).toMatch(/preview\.mp4$/);
	expect(saved.editor.webcam.sourcePath).toMatch(/preview\.mp4\?camera$/);
	expect(JSON.stringify(saved)).not.toContain("filmstrip.mp4");

	await page.getByRole("button", { name: "Publish", exact: true }).click();
	await page.getByRole("row", { name: "Save to device", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Publish", exact: true })
		.getByText("Advanced", { exact: true })
		.click();
	const quality = page.getByRole("row", { name: /^Original/ });
	await expect(quality).toContainText("640 × 360");
	await quality.click();
	// Observe the export demuxer's requests while the editor is still using both proxies.
	const requests = new Set<string>();
	page.context().on("request", (request) => {
		if (
			request.url().includes("/tests/ui/fixtures/") &&
			["xhr", "fetch"].includes(request.resourceType())
		)
			requests.add(request.url());
	});
	await page.getByRole("button", { name: "Export Video", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-encoding", "640x360", {
		timeout: 20000,
	});
	await expect
		.poll(() => Array.from(requests), { timeout: 20000 })
		.toEqual(expect.arrayContaining([saved.videoPath, saved.editor.webcam.sourcePath]));
	expect([...requests].join(",")).not.toContain("filmstrip.mp4");

	// A webcam decode failure must only replace the webcam, not the screen.
	await webcam.dispatchEvent("error");
	await expect(webcam).toHaveAttribute("src", /preview\.mp4\?camera/);
	await expect(proxy).toHaveCount(1);

	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(proxyMenu).toBeEnabled({ timeout: 60000 });
	await expect(original).toHaveCount(1);
	await expect(webcam).toHaveAttribute("src", /preview\.mp4\?camera/);
	await expect(page.locator('[data-variant="clip"]')).toHaveCount(2);
});
