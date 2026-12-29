import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("cold Home serves its cached library before loading the editor and opens a project on demand", async ({
	page,
}) => {
	test.slow();
	await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
	await installDesktopBridgeOverrides(page, () => {
		const path = "/projects/Cold start project.recordly";
		const videoPath = `${location.origin}/tests/ui/fixtures/preview.mp4`;
		const project = {
			version: 2,
			projectId: "cold-home",
			videoPath,
			editor: {},
		};
		let opened = false;
		let attempts = 0;
		window.electronAPI.getEditorStartupView = () => (opened ? "editor" : "home");
		window.electronAPI.getCurrentVideoPath = async () =>
			opened ? { success: true, path: videoPath } : { success: false };
		window.electronAPI.loadCurrentProjectFile = async () =>
			opened ? { success: true, path, project } : { success: false };
		window.electronAPI.listProjectFiles = async () => {
			const doc = document.documentElement;
			doc.dataset.coldLibraryReads = String(Number(doc.dataset.coldLibraryReads ?? 0) + 1);
			return {
				success: true,
				projects: [],
				entries: [
					{
						path,
						name: "Cold start project",
						updatedAt: 1,
						thumbnailPath: `${location.origin}/tests/ui/fixtures/recording-thumbnail.jpg`,
						isCurrent: opened,
						isInProjectsDirectory: true,
					},
				],
			};
		};
		window.electronAPI.openProjectFileAtPath = async (target) => {
			attempts += 1;
			document.documentElement.dataset.openAttempts = String(attempts);
			if (target !== path || attempts === 1) return { success: false, canceled: true };
			opened = true;
			return { success: true, path, project };
		};
		localStorage.setItem("recordly.open-dashboard", String(Date.now()));
	});

	const editorRequests: string[] = [];
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		if (
			/\/(?:EditorWindow|VideoEditor|VideoPlayback|frameRenderer|generateProjectThumbnail|ProjectHoverPreview)\.[jt]sx?$/.test(
				path,
			)
		)
			editorRequests.push(path);
	});

	await page.goto("/?windowType=editor&startupView=home");
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	const card = home.getByRole("button", { name: "Cold start project", exact: true });
	await expect(card).toBeEnabled({ timeout: 30000 });
	await expect(card).toBeInViewport();
	await expect(page.locator(".editor-inspector")).toHaveCount(0);
	expect(editorRequests).toEqual([]);
	await expect(page.locator("html")).toHaveAttribute("data-cold-library-reads", "1");

	await card.focus();
	await page.keyboard.press("Enter");
	await expect(page.locator("html")).toHaveAttribute("data-open-attempts", "1");
	await expect(home).toBeVisible();
	await expect(card).toBeEnabled();
	await expect(page.locator(".editor-inspector")).toHaveCount(0);
	expect(editorRequests).not.toContain("/src/components/video-editor/EditorWindow.tsx");

	await card.focus();
	await page.keyboard.press("Enter");
	await expect(page.locator("html")).toHaveAttribute("data-open-attempts", "2");
	await expect(page.locator(".editor-inspector")).toBeVisible({ timeout: 30000 });
	await expect(home).not.toBeVisible();
	await expect(page.getByRole("button", { name: "Rename project" })).toContainText(
		"Cold start project",
	);
	expect(editorRequests).toContain("/src/components/video-editor/EditorWindow.tsx");
});

test("a recording finalized from standalone Home reloads directly into the editor", async ({
	page,
}) => {
	test.slow();
	await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
	await installDesktopBridgeOverrides(page, () => {
		const stockVideo = window.electronAPI.getCurrentVideoPath;
		const openHud = window.electronAPI.showRecordingHud;
		window.electronAPI.showRecordingHud = (options) => {
			document.documentElement.dataset.hideEditorForHud = String(options?.hideEditor);
			return openHud(options);
		};
		const isFinalized = () => sessionStorage.getItem("test-recording-finalized") === "yes";
		window.electronAPI.getEditorStartupView = () => (isFinalized() ? "editor" : "home");
		window.electronAPI.getCurrentVideoPath = () =>
			isFinalized() ? stockVideo() : Promise.resolve({ success: false });
	});

	await page.goto("/?windowType=editor");
	const home = page.getByRole("dialog", { name: "Projects dashboard", exact: true });
	await home.getByRole("button", { name: "Record new", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("data-hud-opened", "true");
	await expect(page.locator("html")).toHaveAttribute("data-hide-editor-for-hud", "true");
	await expect(page.locator(".editor-inspector")).toHaveCount(0);

	// Model the native navigation after capture: set a finalized session, then reload
	// the same renderer URL. The synchronous native startup view now selects Editor.
	await page.evaluate(() => sessionStorage.setItem("test-recording-finalized", "yes"));
	await page.reload();
	await expect(page.locator(".editor-inspector")).toBeVisible({ timeout: 30000 });
	await expect(page.locator(".editor-preview-frame video").first()).toBeAttached();
	await expect(home).not.toBeVisible();
});

for (const initiallyFocused of [true, false]) {
	test(`Home resumes deferred notifications after focus mode is disabled (${initiallyFocused ? "enabled on launch" : "enabled during loading"})`, async ({
		page,
	}) => {
		await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
		await installDesktopBridgeOverrides(
			page,
			(initiallyFocused) => {
				const api = window.electronAPI;
				api.getEditorStartupView = () => "home";
				api.getCurrentVideoPath = async () => ({ success: false });
				api.loadCurrentProjectFile = async () => ({ success: false });
				api.getFocusModeStatus = async () => ({
					success: true,
					enabled: initiallyFocused,
					supported: true,
				});
				api.onFocusModeChanged = (listener) => {
					const change = (event: Event) =>
						listener({
							success: true,
							supported: true,
							enabled: (event as CustomEvent<boolean>).detail,
						});
					window.addEventListener("test-focus", change);
					document.documentElement.dataset.focusListening = "true";
					return () => window.removeEventListener("test-focus", change);
				};
				let pending = !initiallyFocused;
				let feedRequests = 0;
				api.getAnnouncements = async () => {
					// The dialog also fetches the feed. Wait for both consumers when
					// testing a focus change during notification loading.
					feedRequests++;
					if (initiallyFocused || feedRequests >= 2)
						document.documentElement.dataset.feedLoaded = "true";
					if (pending) {
						await new Promise<void>((resolve) =>
							window.addEventListener(
								"test-feed-release",
								() => {
									pending = false;
									resolve();
								},
								{ once: true },
							),
						);
					}
					return {
						announcements: [
							{
								id: "focus-test",
								title: "One-time alert",
								body: "Test message",
								presentation: "notification",
								maxImpressions: 1,
								priority: 100,
							},
						],
					};
				};
				const get = api.getAppSetting;
				const set = api.setAppSetting;
				api.getAppSetting = (key) =>
					key === "announcementImpressionCounts"
						? JSON.parse(sessionStorage.getItem(key) ?? "{}")
						: get(key);
				api.setAppSetting = (key, value) => {
					if (key === "dismissedAnnouncementIds")
						sessionStorage.setItem(key, JSON.stringify(value));
					if (key === "announcementImpressionCounts")
						sessionStorage.setItem(key, JSON.stringify(value));
					return set(key, value);
				};
				localStorage.setItem("recordly.open-dashboard", String(Date.now()));
			},
			initiallyFocused,
		);
		await page.goto("/?windowType=editor&startupView=home");
		await expect(page.locator("html")).toHaveAttribute("data-focus-listening", "true");
		await expect(page.locator("html")).toHaveAttribute("data-feed-loaded", "true");
		if (!initiallyFocused) {
			await page.evaluate(() => {
				window.dispatchEvent(new CustomEvent("test-focus", { detail: true }));
				window.dispatchEvent(new Event("test-feed-release"));
			});
		}
		await expect(page.getByText("One-time alert")).toHaveCount(0);
		const count = () =>
			page.evaluate(
				() =>
					JSON.parse(sessionStorage.getItem("announcementImpressionCounts") ?? "{}")[
						"focus-test"
					] ?? 0,
			);
		expect(await count()).toBe(0);
		await page.evaluate(() =>
			window.dispatchEvent(new CustomEvent("test-focus", { detail: false })),
		);
		await expect(page.getByText("One-time alert")).toBeVisible();
		expect(await count()).toBe(1);
		await page.evaluate(() =>
			window.dispatchEvent(new CustomEvent("test-focus", { detail: true })),
		);
		await expect(page.getByText("One-time alert")).toHaveCount(0, { timeout: 3000 });
		expect(await count()).toBe(1);
		expect(
			await page.evaluate(() =>
				JSON.parse(sessionStorage.getItem("dismissedAnnouncementIds") ?? "[]"),
			),
		).not.toContain("focus-test");
	});
}
