import { expect, type Locator, test } from "@playwright/test";
import { PREVIEW_LOAD_QUERY } from "../../src/shared/previewDiagnostics";
import { resumeEditorFromHome } from "./account-navigation";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function failPreviewAsUnsupported(preview: Locator) {
	await preview.evaluate((video) => {
		Object.defineProperty(video, "error", {
			configurable: true,
			value: {
				code: MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED,
				message: "DEMUXER_ERROR_COULD_NOT_PARSE: https://example.invalid/private-media.mp4",
			},
		});
		video.dispatchEvent(new Event("error"));
	});
}

test("a rejected local MP4 attaches the failed HTTP and file evidence to the submitted report", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const filePath = "/recordings/private-source.mp4";
		const url = new URL("http://127.0.0.1:43199/video");
		url.searchParams.set("path", filePath);
		url.searchParams.set("token", "a".repeat(64));
		window.electronAPI.getCurrentVideoPath = async () => ({ success: true, path: filePath });
		window.electronAPI.getLocalMediaUrl = async () => ({ success: true, url: url.href });
		window.electronAPI.inspectMediaPreview = async () => ({
			success: true,
			evidence: {
				requests: [
					{ method: "GET", rangeRequested: true, status: 416, outcome: "empty-file" },
				],
				file: {
					status: "skipped",
					reason: "empty-file",
					fileBytes: 0,
					contentType: "video/mp4",
				},
			},
		});
	});
	const failedLoadIds = new Set<string>();
	await page.route("http://127.0.0.1:43199/video?**", async (route) => {
		const loadId = new URL(route.request().url()).searchParams.get(PREVIEW_LOAD_QUERY);
		if (loadId) failedLoadIds.add(loadId);
		const previewOrigin = new URL(page.url()).origin;
		await route.fulfill({
			status: loadId ? 416 : 404,
			headers: { "Access-Control-Allow-Origin": previewOrigin, "Content-Range": "bytes */0" },
			body: "",
		});
	});
	const reports: Record<string, unknown>[] = [];
	await page.route("**/functions/v1/submit-export-error", async (route) => {
		reports.push(route.request().postDataJSON());
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: '{"success":true}',
		});
	});
	await page.goto("/?windowType=editor");
	const popup = page.getByRole("dialog", { name: "The recording couldn’t be played" });
	await expect(popup).toBeVisible({ timeout: 20_000 });
	await popup.getByRole("button", { name: "Report Error", exact: true }).click();
	await expect(popup.getByRole("button", { name: "Report sent", exact: true })).toBeDisabled();
	expect(reports).toHaveLength(1);
	const { previewFailures } = JSON.parse(reports[0].logs as string);
	expect(failedLoadIds.size).toBe(2);
	expect(previewFailures.map((failure: { loadId: string }) => failure.loadId)).toEqual([
		...failedLoadIds,
	]);
	expect(previewFailures[0]).toMatchObject({
		transport: "local-media-server",
		code: 4,
		loadedMetadata: false,
		loadedData: false,
		recovery: "same-url",
		sourceStatus: "captured",
		source: {
			requests: [{ status: 416, outcome: "empty-file" }],
			file: { reason: "empty-file", fileBytes: 0 },
		},
	});
	expect(previewFailures[1]).toMatchObject({ code: 4, sourceStatus: "captured" });
	expect(JSON.stringify(previewFailures)).not.toMatch(/private-source|token|127\.0\.0\.1/);
});

test("localized media errors recover once even when the refreshed URL is unchanged", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.addInitScript(() => localStorage.setItem("recordly.locale", "zh-CN"));
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentVideoPath = async () => ({
			success: true,
			path: "/recordings/preview.mp4",
		});
		window.electronAPI.getLocalMediaUrl = async () => ({
			success: true,
			url: `${location.origin}/tests/ui/fixtures/preview.mp4`,
		});
	});
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20_000 });
	const preview = page.locator('video[src*="fixtures/preview.mp4"]').first();
	const originalPreview = await preview.elementHandle();
	if (!originalPreview) throw new Error("Missing original preview");
	await page.evaluate(() => {
		const resolve = window.electronAPI.getLocalMediaUrl;
		let refreshes = 0;
		window.electronAPI.getLocalMediaUrl = async (path) => {
			if (path === "/recordings/preview.mp4") {
				document.documentElement.dataset.mediaRefreshes = String(++refreshes);
				await new Promise<void>((done) =>
					window.addEventListener("finish-media-refresh", () => done(), { once: true }),
				);
			}
			return resolve(path);
		};
	});
	await failPreviewAsUnsupported(preview);
	await expect(page.locator("html")).toHaveAttribute("data-media-refreshes", "1");
	await failPreviewAsUnsupported(preview);
	const popup = page.getByRole("dialog", { name: "无法播放录制文件", exact: true });
	await expect(popup).toHaveCount(0);
	await expect(page.locator("html")).toHaveAttribute("data-media-refreshes", "1");
	await page.evaluate(() => window.dispatchEvent(new Event("finish-media-refresh")));
	await expect.poll(() => originalPreview.evaluate((video) => video.isConnected)).toBe(false);
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20_000 });
	await failPreviewAsUnsupported(preview);
	await expect(popup).toBeVisible();
	await expect(popup).toContainText(
		"请尝试重新打开录制文件。如果仍无法播放，请导入受支持的视频或录制文件的其他副本。",
	);
	await popup.getByText("技术详情", { exact: true }).click();
	await expect(popup).toContainText("无法加载视频 — preview.mp4");
	await expect(page.locator("html")).toHaveAttribute("data-media-refreshes", "1");
});

test("an outgoing preview’s delayed recovery does not replace an opened project", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentVideoPath = async () => ({
			success: true,
			path: "/recordings/preview.mp4",
		});
		window.electronAPI.getLocalMediaUrl = async () => ({
			success: true,
			url: `${location.origin}/tests/ui/fixtures/preview.mp4`,
		});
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
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20_000 });
	await page.evaluate(() => {
		const resolve = window.electronAPI.getLocalMediaUrl;
		window.electronAPI.getLocalMediaUrl = async (path) => {
			if (path === "/recordings/preview.mp4") {
				document.documentElement.dataset.mediaRefreshPending = "true";
				await new Promise<void>((done) =>
					window.addEventListener("finish-media-refresh", () => done(), { once: true }),
				);
			}
			return resolve(path);
		};
	});
	await failPreviewAsUnsupported(page.locator('video[src*="fixtures/preview.mp4"]').first());
	await expect(page.locator("html")).toHaveAttribute("data-media-refresh-pending", "true");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	await home.getByRole("button", { name: "Second project", exact: true }).click();
	await expect(home).not.toBeVisible();
	const activePreview = page.locator('video[src*="fixtures/filmstrip.mp4"]').first();
	await expect(activePreview).toBeAttached();
	await expect(page.locator("[data-preview-overlay]")).toBeVisible();
	await page.evaluate(async () => {
		window.dispatchEvent(new Event("finish-media-refresh"));
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	await expect(activePreview).toBeAttached();
	await expect(
		page.getByRole("dialog", { name: "The recording couldn’t be played" }),
	).toHaveCount(0);
});

test("preview failures use a dismissible popup without replacing the editor", async ({
	page,
}, testInfo) => {
	test.setTimeout(60_000);
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible({
		timeout: 20_000,
	});
	const preview = page.locator('video[src*="fixtures/preview.mp4"]').first();
	await expect(preview).toBeAttached();
	const originalPreview = await preview.elementHandle();
	if (!originalPreview) throw new Error("Missing preview fixture");
	await failPreviewAsUnsupported(preview);
	// One automatic URL refresh still runs before showing recovery controls.
	await expect.poll(() => originalPreview.evaluate((video) => video.isConnected)).toBe(false);
	const popup = page.getByRole("dialog", {
		name: "The recording couldn’t be played",
		exact: true,
	});
	await expect(popup).toHaveCount(0);
	const currentPreview = await preview.elementHandle();
	if (!currentPreview) throw new Error("Missing recovered preview fixture");
	await preview.dispatchEvent("error");
	await expect(popup).toBeVisible();
	await expect(popup).toContainText("preview.mp4");
	await expect(popup.getByRole("button", { name: "Open Projects", exact: true })).toHaveCount(0);
	await expect(popup.getByRole("button", { name: "Open another file", exact: true })).toHaveCount(
		0,
	);
	expect(await currentPreview.evaluate((video) => video.isConnected)).toBe(true);
	const bounds = await popup.boundingBox();
	expect(bounds?.width).toBeLessThanOrEqual(480);
	expect(bounds?.height).toBeLessThan(600);
	await page.screenshot({
		path: testInfo.outputPath("playback-error-popup.png"),
		animations: "disabled",
	});
	const reports: Record<string, unknown>[] = [];
	await page.route("**/functions/v1/submit-export-error", async (route) => {
		reports.push(route.request().postDataJSON());
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: '{"success":true}',
		});
	});
	await popup.getByRole("button", { name: "Report Error", exact: true }).click();
	await expect(popup.getByRole("button", { name: "Report sent", exact: true })).toBeDisabled();
	expect(reports).toHaveLength(1);
	expect(reports[0]).toMatchObject({ schemaVersion: 2, context: "project-load" });
	const diagnostics = JSON.parse(reports[0].logs as string);
	const previewLogs = (diagnostics.logs as string[])
		.filter((log) => log.includes("Video load error"))
		.join("\n");
	expect(previewLogs).toMatch(
		/format not supported code=4 readyState=\d networkState=\d transport=http pipeline=DEMUXER_ERROR_COULD_NOT_PARSE/,
	);
	expect(previewLogs).not.toMatch(/private-media|fixtures\/preview\.mp4/);
	expect(diagnostics.operationHistory).toContainEqual(
		expect.objectContaining({
			name: "editor.preview-url-refresh",
			phase: "finish",
			stage: "same-url",
			outcome: "succeeded",
		}),
	);
	await popup.getByRole("button", { name: "Try again", exact: true }).click();
	await expect(popup).toHaveCount(0);
	await preview.dispatchEvent("error");
	await expect(popup).toBeVisible();
	const failedPreview = await preview.elementHandle();
	if (!failedPreview) throw new Error("Missing retry preview fixture");
	await popup.getByRole("button", { name: "Close", exact: true }).click();
	await expect(popup).toHaveCount(0);
	expect(await failedPreview.evaluate((video) => video.isConnected)).toBe(true);
	await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Parakeet v3 Speech model", exact: true }),
	).toBeVisible();
	// Repeated error callbacks from the same failed preview must not reopen it.
	await preview.dispatchEvent("error");
	await expect(popup).toHaveCount(0);
});

test("failed project opens preserve the editor and retry the selected project", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.listProjectFiles = async () => ({
			success: true,
			entries: [
				{
					path: "/projects/demo.recordly",
					name: "Demo project",
					updatedAt: Date.now(),
					thumbnailPath: null,
					isCurrent: false,
					isInProjectsDirectory: true,
				},
			],
		});
		let attempts = 0;
		window.electronAPI.openProjectFileAtPath = async (path) => {
			attempts += 1;
			document.documentElement.dataset.openAttempts = String(attempts);
			if (attempts === 1) throw new Error("EIO: temporary disk read failure");
			return {
				success: true,
				path,
				project: {
					version: 2,
					videoPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
					editor: {},
				},
			};
		};
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	await home.getByRole("button", { name: "Demo project", exact: true }).click();
	await expect(
		page.getByText("We couldn’t open this file: demo.recordly", { exact: true }),
	).toBeVisible();
	await expect(home).toBeVisible();
	await resumeEditorFromHome(page);
	await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
	await expect(
		page.getByRole("heading", { level: 1, name: "We couldn’t open this file" }),
	).toHaveCount(0);
	await page.getByRole("button", { name: "Try again", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-open-attempts", "2");
	await expect(home).not.toBeVisible();
	await expect(
		page.getByText("We couldn’t open this file: demo.recordly", { exact: true }),
	).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
});

test("startup errors offer details in a compact popup and dismiss back to the editor", async ({
	page,
}, testInfo) => {
	test.setTimeout(60_000);
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentVideoPath = async () => {
			throw new Error("EACCES: permission denied");
		};
	});
	await page.goto("/?windowType=editor");
	const popup = page.getByRole("dialog", { name: "Access to this file was denied", exact: true });
	await expect(popup).toBeVisible({ timeout: 20_000 });
	await expect(popup.getByRole("button", { name: "Open Projects", exact: true })).toHaveCount(0);
	await expect(popup.getByRole("button", { name: "Open another file", exact: true })).toHaveCount(
		0,
	);
	const details = popup.getByText("Error loading video: Error: EACCES: permission denied", {
		exact: true,
	});
	await expect(details).not.toBeVisible();
	await popup.getByText("Technical details", { exact: true }).click();
	await expect(details).toBeVisible();
	await page.screenshot({
		path: testInfo.outputPath("startup-error-popup.png"),
		animations: "disabled",
	});
	await page.keyboard.press("Escape");
	await expect(popup).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Home", exact: true })).toBeVisible();
});
