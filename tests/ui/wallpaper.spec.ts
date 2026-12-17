import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

test("Web wallpapers prompt guests to sign in before loading the feed", async ({ page }) => {
	await installDesktopBridge(page, "preview.mp4", { signedIn: false, onboarded: true });
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.searchUnsplashWallpapers = async () => {
			document.documentElement.dataset.guestSearch = "called";
			return { status: "error" };
		};
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("row", { name: "Web", exact: true }).click();
	const web = page.locator('[data-background-panel="web"]');
	await expect(web.getByRole("searchbox")).toHaveCount(0);
	await expect(
		web.getByText("This feature is in beta; uninterrupted access not guaranteed."),
	).toBeVisible();
	await web
		.getByRole("button", { name: "Sign in to search for backgrounds", exact: true })
		.click();
	await expect(page.getByRole("dialog").getByRole("textbox", { name: /^Email/ })).toBeVisible();
	await expect(page.locator("html")).not.toHaveAttribute("data-guest-search", "called");
});

test("searches Unsplash and builds a mixed home feed from wallpaper activity", async ({ page }) => {
	test.setTimeout(45000);
	await page.emulateMedia({ colorScheme: "dark" });
	await installDesktopBridge(page);
	const previewUrl = "https://images.unsplash.com/photo-ocean-cliff?ixid=test&w=200";
	const imageUrl = "https://images.unsplash.com/photo-ocean-cliff?ixid=test&w=1920";
	const downloadLocation = "https://api.unsplash.com/photos/ocean-cliff/download?ixid=test";
	const artistUrl = "https://unsplash.com/@artist?utm_source=recordly&utm_medium=referral";
	const offlineFile = "/recordly-test/saved-unsplash-wallpapers/ocean-cliff.jpg";
	await installDesktopBridgeOverrides(
		page,
		({ photo, jpeg, offlineFile }) => {
			const savedKey = "test.unsplash-offline-copy";
			const readCopy = async (filename: string) =>
				filename === offlineFile && localStorage.getItem(savedKey) === photo.imageUrl
					? {
							success: true,
							data: Uint8Array.from(atob(jpeg), (char) => char.charCodeAt(0)),
						}
					: { success: false };
			window.electronAPI.saveUnsplashWallpaperCopy = async (url, location) => {
				if (url !== photo.imageUrl || location !== photo.downloadLocation) return false;
				localStorage.setItem(savedKey, url);
				document.documentElement.dataset.unsplashOfflineSave = location;
				return true;
			};
			window.electronAPI.findUnsplashWallpaperCopy = async (url) =>
				!document.documentElement.hasAttribute("data-delay-copy") &&
				url === localStorage.getItem(savedKey)
					? offlineFile
					: null;
			window.electronAPI.readLocalFile = readCopy;
			window.electronAPI.generateWallpaperThumbnail = readCopy;
			const feedTitles: Record<string, string> = {
				discovery: "Discovery",
				wallpaper: "Starter",
				abstract: "Abstract",
				ocean: "Ocean",
				lakes: "Lakes",
			};
			// The main process caches successful lookups per session, including
			// the starter query shared across successive feed loads.
			const feedCache = new Map<string, (typeof photo)[]>();
			window.electronAPI.searchUnsplashWallpapers = async (query) => {
				// The feed reuses the original spelling after a successful search.
				const source = query?.toLowerCase() ?? "discovery";
				const feedTitle =
					!query || query === "wallpaper" || sessionStorage.getItem(`searched:${query}`)
						? feedTitles[source]
						: undefined;
				if (feedTitle) {
					const cached = feedCache.get(source);
					if (cached) return { status: "ok", photos: cached };
					const counts = document.documentElement.dataset;
					counts.unsplashHomeQueries = [counts.unsplashHomeQueries, source]
						.filter(Boolean)
						.join(",");
					const photos = Array.from({ length: 16 }, (_, index) => ({
						...photo,
						id: `${source}-${index + 1}`,
						title: `${feedTitle} wallpaper ${index + 1}`,
					}));
					if (source === "ocean") photos.unshift(photo);
					if (source === "lakes") {
						photos.unshift({ ...photo, id: "ocean-1", title: "Ocean wallpaper 1" });
					}
					feedCache.set(source, photos);
					return {
						status: "ok",
						photos,
					};
				}
				sessionStorage.setItem(`searched:${query}`, "1");
				document.documentElement.dataset.unsplashQuery = query;
				return {
					status: "ok",
					photos: [
						photo,
						...Array.from({ length: 29 }, (_, index) => ({
							...photo,
							id: `mountain-${index}`,
							title: `Mountain wallpaper ${index + 1}`,
						})),
					],
				};
			};
			window.electronAPI.trackUnsplashWallpaper = async (location) => {
				document.documentElement.dataset.unsplashDownload = location;
				return true;
			};
		},
		{
			photo: {
				id: "ocean-cliff",
				title: "Ocean cliff",
				artist: "Example Photographer",
				artistUrl,
				pageUrl:
					"https://unsplash.com/photos/ocean-cliff?utm_source=recordly&utm_medium=referral",
				previewUrl,
				imageUrl,
				downloadLocation,
			},
			jpeg: readFileSync("tests/ui/fixtures/recording-thumbnail.jpg").toString("base64"),
			offlineFile,
		},
	);
	const wallpaperReady = Promise.withResolvers<void>();
	let unsplashOffline = false;
	await page.route("https://images.unsplash.com/photo-ocean-cliff**", async (route) => {
		if (unsplashOffline) return route.abort("internetdisconnected");
		if (new URL(route.request().url()).searchParams.get("w") === "1920") {
			await wallpaperReady.promise;
		}
		await route.fulfill({
			path: "tests/ui/fixtures/recording-thumbnail.jpg",
			headers: { "access-control-allow-origin": "*" },
		});
	});
	await page.goto("/?windowType=editor");
	const saved = page.getByRole("row", { name: "Saved", exact: true });
	const sections = page.getByRole("grid", { name: "Background", exact: true });
	const section = page.getByTestId("background-slider");
	await expect(saved).toBeVisible({ timeout: 20000 });
	const sectionHeight = await section.evaluate((element) => element.clientHeight);
	expect(sectionHeight).toBeGreaterThan(0);
	await expect(sections.getByRole("row").first()).toHaveAccessibleName("Saved");
	await expect(saved.locator('svg[data-icon-style="bold"]')).toBeVisible();
	await expect(saved).toHaveText("");
	await sections.evaluate((row) => {
		row.style.width = "160px";
	});
	await expect
		.poll(() => sections.evaluate((row) => row.scrollWidth > row.clientWidth))
		.toBe(true);
	await page.getByRole("row", { name: "Web", exact: true }).click();
	const web = page.locator('[data-background-panel="web"]');
	const search = web.getByRole("searchbox", { name: "Search Unsplash" });
	const submit = web.getByRole("button", { name: "Search", exact: true });
	await expect(submit).toBeDisabled();
	await expect(submit).toHaveText("");
	const suggestions = web.getByRole("group", { name: "Suggested searches" });
	await expect(suggestions.getByRole("button")).toHaveText(["Mountains", "Abstract", "Pastel"]);
	await suggestions.evaluate((row) => {
		row.parentElement!.style.width = "120px";
	});
	const chipRows = await suggestions
		.getByRole("button")
		.evaluateAll((chips) => chips.map((chip) => chip.getBoundingClientRect().top));
	expect(new Set(chipRows).size).toBe(1);
	const startFade = web.locator('[data-suggestion-fade="start"]');
	const endFade = web.locator('[data-suggestion-fade="end"]');
	await expect(startFade).toHaveCount(0);
	await expect(endFade).toHaveCSS("backdrop-filter", "blur(1px)");
	await expect(suggestions).toHaveCSS("mask-image", /linear-gradient/);
	await suggestions.hover();
	await page.mouse.wheel(150, 0);
	await expect.poll(() => suggestions.evaluate((row) => row.scrollLeft)).toBeGreaterThan(0);
	await expect(startFade).toBeVisible();
	await expect(endFade).toHaveCount(0);
	await suggestions.evaluate((row) => {
		row.parentElement!.style.removeProperty("width");
	});
	await expect(search).toHaveValue("");
	await expect(web.locator(".wallpaper-tile")).toHaveCount(15);
	await expect(web.getByRole("button", { name: /^Discovery wallpaper / })).toHaveCount(11);
	await expect(web.getByRole("button", { name: /^Starter wallpaper / })).toHaveCount(4);
	await expect(
		web.getByRole("button", { name: "Starter wallpaper 1", exact: true }),
	).toBeVisible();
	await search.fill(" ");
	await expect(web.locator(".wallpaper-tile")).toHaveCount(15);
	await search.clear();
	await sections.getByRole("row", { name: "Image", exact: true }).click();
	await page.getByRole("row", { name: "Web", exact: true }).click();
	await expect(web.locator(".wallpaper-tile")).toHaveCount(15);
	await expect(page.locator("html")).toHaveAttribute(
		"data-unsplash-home-queries",
		"discovery,wallpaper",
	);
	await expect(page.locator("html")).not.toHaveAttribute("data-unsplash-query");
	await suggestions.getByRole("button", { name: "Abstract", exact: true }).click();
	await expect(search).toHaveValue("Abstract");
	await expect(search).toBeFocused();
	await expect(page.locator("html")).toHaveAttribute("data-unsplash-query", "Abstract");
	await expect(suggestions).toHaveCount(0);
	await expect(web.getByRole("button", { name: "Starter wallpaper 1", exact: true })).toHaveCount(
		0,
	);
	await expect(submit).toBeEnabled();
	await search.clear();
	await expect(web.getByRole("button", { name: /^Abstract wallpaper / })).toHaveCount(2);
	await expect(
		web.getByRole("button", { name: "Starter wallpaper 1", exact: true }),
	).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute(
		"data-unsplash-home-queries",
		"discovery,wallpaper,abstract",
	);
	await search.fill("Lakes");
	const inputBounds = (await search.boundingBox())!;
	const buttonBounds = (await submit.boundingBox())!;
	expect(buttonBounds.x).toBeGreaterThan(inputBounds.x + inputBounds.width / 2);
	expect(buttonBounds.x + buttonBounds.width).toBeLessThanOrEqual(
		inputBounds.x + inputBounds.width,
	);
	await submit.click();
	await expect(page.locator("html")).toHaveAttribute("data-unsplash-query", "Lakes");
	await expect(submit).toBeEnabled();
	await search.fill("Ocean");
	await search.press("Enter");
	const tile = web.getByRole("button", { name: "Ocean cliff", exact: true });
	await expect(tile.locator("img")).toHaveAttribute("src", previewUrl);
	const webTileBounds = (await tile.boundingBox())!;
	expect(webTileBounds.width / webTileBounds.height).toBeCloseTo(4 / 3, 1);
	await expect(web.locator(".wallpaper-tile")).toHaveCount(30);
	await expect(web.getByText("Example Photographer")).toHaveCount(0);
	expect(await section.evaluate((element) => element.clientHeight)).toBe(sectionHeight);
	const webScroller = web.locator('[data-background-scroller="web"]');
	await webScroller.hover();
	await page.mouse.wheel(0, 160);
	await expect
		.poll(() => webScroller.evaluate((element) => element.scrollTop))
		.toBeGreaterThan(0);
	expect(await section.evaluate((element) => element.clientHeight)).toBe(sectionHeight);
	await expect(page.locator("html")).toHaveAttribute("data-unsplash-query", "Ocean");
	await expect(page.locator("html")).not.toHaveAttribute("data-unsplash-download");
	await tile.hover();
	await expect(page.getByRole("tooltip")).toHaveText("Photo by Example Photographer on Unsplash");
	const heart = web.getByRole("button", { name: "Favorite Ocean cliff", exact: true });
	await heart.click();
	await expect(heart).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("html")).toHaveAttribute(
		"data-unsplash-offline-save",
		downloadLocation,
	);
	await expect(tile).toHaveAttribute("aria-pressed", "false");
	await expect(page.locator("html")).not.toHaveAttribute("data-unsplash-download");

	await saved.click();
	const gallery = page.locator('[data-background-panel="saved"]');
	const savedTile = gallery.getByRole("button", { name: "Ocean cliff", exact: true });
	// Avoid the offline resolver's short probe timeout while the remote decode is gated.
	await page.evaluate(() => document.documentElement.setAttribute("data-delay-copy", ""));
	const wallpaperRequested = page.waitForRequest(imageUrl);
	await savedTile.click();
	try {
		await wallpaperRequested;
		await expect(savedTile.locator("img")).toBeVisible();
		await expect(savedTile.locator("img")).toHaveAttribute("src", previewUrl);
		await expect(savedTile.locator("svg")).toHaveCount(0);
		await expect(savedTile).toHaveAttribute("aria-pressed", "false");
		await expect(page.getByText("Applying wallpaper…")).toHaveCount(0);
		await sections.getByRole("row", { name: "Web", exact: true }).click();
		await expect(
			web.getByRole("button", { name: "Mountain wallpaper 1", exact: true }),
		).toBeEnabled();
		await saved.click();
	} finally {
		wallpaperReady.resolve();
		await page.evaluate(() => document.documentElement.removeAttribute("data-delay-copy"));
	}
	await expect(savedTile).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("html")).toHaveAttribute("data-unsplash-download", downloadLocation);
	const creditText = "Photo by Example Photographer on Unsplash";
	const preview = page.locator(".editor-preview-stage");
	// The credit sits in the preview toolbar, left of the centered Crop button.
	const credit = page.getByRole("link", { name: creditText, exact: true });
	await expect(credit).toBeVisible();
	await expect(credit).toHaveAttribute(
		"href",
		"https://unsplash.com/photos/ocean-cliff?utm_source=recordly&utm_medium=referral",
	);
	await expect(credit).toHaveCSS("opacity", "0.6");
	await expect(section.getByText(creditText, { exact: true })).toHaveCount(0);
	await expect(preview.getByText(creditText, { exact: true })).toHaveCount(0);
	const cropBounds = (await page
		.getByRole("button", { name: "Crop", exact: true })
		.boundingBox())!;
	const creditBounds = (await credit.boundingBox())!;
	expect(creditBounds.x + creditBounds.width).toBeLessThan(cropBounds.x);
	expect(creditBounds.y + creditBounds.height / 2).toBeCloseTo(
		cropBounds.y + cropBounds.height / 2,
		0,
	);
	await credit.hover();
	await expect(credit).toHaveCSS("opacity", "1");
	await preview.hover();
	await expect(credit).toHaveCSS("opacity", "0.6");
	// Keyboard focus (focus-visible) brightens it; the credit follows Crop in tab order.
	await page.getByRole("button", { name: "Crop", exact: true }).focus();
	await page.keyboard.press("Tab");
	await expect(credit).toBeFocused();
	await expect(credit).toHaveCSS("opacity", "1");
	expect(await section.evaluate((element) => element.clientHeight)).toBe(sectionHeight);
	await sections.getByRole("row", { name: "Image", exact: true }).click();
	const images = page.locator('[data-background-panel="image"]');
	await expect(images).toBeVisible();
	await expect(images.getByRole("button", { name: "Ocean cliff", exact: true })).toHaveCount(0);
	await expect(credit).toBeVisible();
	await page.reload({ waitUntil: "domcontentloaded" });
	await saved.click();
	await expect(savedTile).toBeVisible();
	await expect(gallery.getByText("Example Photographer")).toHaveCount(0);
	await sections.getByRole("row", { name: "Web", exact: true }).click();
	await expect(search).toHaveValue("");
	await expect(suggestions.getByRole("button")).toHaveText(["Ocean", "Lakes", "Ocean wallpaper"]);
	await expect(page.locator("html")).toHaveAttribute(
		"data-unsplash-home-queries",
		"ocean,wallpaper,lakes",
	);
	await expect(web.locator(".wallpaper-tile")).toHaveCount(15);
	await expect(web.getByRole("button", { name: /^Ocean wallpaper / })).toHaveCount(5);
	await expect(web.getByRole("button", { name: /^Starter wallpaper / })).toHaveCount(8);
	await expect(web.getByRole("button", { name: /^Lakes wallpaper / })).toHaveCount(2);
	await expect(web.getByRole("button", { name: "Ocean wallpaper 1", exact: true })).toHaveCount(
		1,
	);
	await expect(web.getByRole("button", { name: "Ocean cliff", exact: true })).toHaveCount(0);
	await suggestions.getByRole("button", { name: "Ocean wallpaper", exact: true }).click();
	await expect(search).toHaveValue("Ocean wallpaper");
	await expect(page.locator("html")).toHaveAttribute("data-unsplash-query", "Ocean wallpaper");
	await expect(web.locator(".wallpaper-tile")).toHaveCount(30);
	await sections.getByRole("row", { name: "Image", exact: true }).click();
	await images.locator(".wallpaper-tile:enabled").first().click();
	await expect(credit).toHaveCount(0);
	unsplashOffline = true;
	await page.reload({ waitUntil: "domcontentloaded" });
	await saved.click();
	await expect(savedTile.locator("img")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
	await savedTile.click();
	await expect(savedTile).toHaveAttribute("aria-pressed", "true");
	await expect(preview.locator('[style*="data:image/jpeg;base64,"]').first()).toBeVisible();
	await expect(credit).toBeVisible();
	await expect(page.locator("html")).not.toHaveAttribute("data-unsplash-download");
	await gallery.getByRole("button", { name: "Favorite Ocean cliff", exact: true }).click();
	await expect(gallery.getByText("Favorite a wallpaper to find it here.")).toBeVisible();
});

test("wallpaper tiles add, select and remove custom backgrounds without nested controls", async ({
	page,
}) => {
	test.setTimeout(60000);
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const add = page.getByRole("button", { name: "Add wallpaper", exact: true });
	await expect(add).toBeVisible({ timeout: 20000 });
	await add.focus();
	const gridInsets = await add.evaluate((tile) => {
		const rect = tile.getBoundingClientRect();
		const viewport = tile.closest("[data-background-scroller]")!.getBoundingClientRect();
		return { top: rect.top - viewport.top, left: rect.left - viewport.left };
	});
	expect(gridInsets.top).toBeGreaterThanOrEqual(4);
	expect(gridInsets.left).toBeGreaterThanOrEqual(4);
	await expect(page.getByRole("button", { name: "Upload Custom", exact: true })).toHaveCount(0);
	const initialSelection = page.locator('aside button[aria-pressed="true"]');
	const originalName = await initialSelection.getAttribute("aria-label");
	const chooser = page.waitForEvent("filechooser");
	await add.click();
	await (await chooser).setFiles("public/wallpapers/wallpaper1.jpg");
	const custom = page.getByRole("button", { name: "Custom wallpaper 1", exact: true });
	const remove = page.getByRole("button", { name: "Remove Custom wallpaper 1", exact: true });
	await expect(custom).toHaveAttribute("aria-pressed", "true");
	const customTileBounds = (await custom.boundingBox())!;
	expect(customTileBounds.width / customTileBounds.height).toBeCloseTo(4 / 3, 1);
	await expect(page.locator("aside button button")).toHaveCount(0);
	await page.getByRole("button", { name: "Rename project" }).hover();
	await expect(remove).toHaveCSS("opacity", "0");
	await custom.hover();
	await expect(remove).toHaveCSS("opacity", "1");
	const favorite = page.getByRole("button", { name: "Favorite Custom wallpaper 1", exact: true });
	await favorite.click();
	await expect(favorite).toHaveAttribute("aria-pressed", "true");
	await page.screenshot({
		path: "test-results/editor-wallpaper-hover.png",
		animations: "disabled",
	});
	// Removing an unselected tile must preserve the current background.
	const original = page.getByRole("button", { name: originalName!, exact: true });
	await original.click();
	await custom.hover();
	await remove.click();
	await expect(custom).toHaveCount(0);
	await expect(original).toHaveAttribute("aria-pressed", "true");
	// The same file can be added again and removed with the keyboard.
	const secondChooser = page.waitForEvent("filechooser");
	await add.click();
	await (await secondChooser).setFiles("public/wallpapers/wallpaper1.jpg");
	await expect(custom).toHaveAttribute("aria-pressed", "true");
	await remove.focus();
	await expect(remove).toHaveCSS("opacity", "1");
	await page.keyboard.press("Enter");
	await expect(custom).toHaveCount(0);
	await expect(original).toHaveAttribute("aria-pressed", "true");
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(add).toBeVisible({ timeout: 20000 });
	await expect(custom).toHaveCount(0);
});

test("video wallpapers share the gallery's add and remove controls", async ({ page }) => {
	test.setTimeout(60000);
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const original = page.locator('aside button[aria-pressed="true"]');
	await expect(original).toBeVisible({ timeout: 20000 });
	const originalName = await original.getAttribute("aria-label");
	await page.getByRole("row", { name: "Video", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Add video wallpaper", exact: true }),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Upload Video", exact: true })).toHaveCount(0);
	await page.evaluate(() => {
		window.electronAPI.openVideoFilePicker = async () => ({
			success: true,
			path: `${location.origin}/tests/ui/fixtures/preview.mp4`,
		});
	});
	await page.getByRole("button", { name: "Add video wallpaper", exact: true }).click();
	const video = page.getByRole("button", { name: "preview.mp4", exact: true });
	await expect(video).toHaveAttribute("aria-pressed", "true");
	const videoTile = await video.boundingBox();
	expect(videoTile!.height).toBeLessThan(50);
	await video.hover();
	await page.screenshot({
		path: "test-results/editor-video-wallpaper-hover.png",
		animations: "disabled",
	});
	await page.getByRole("button", { name: "Remove preview.mp4", exact: true }).click();
	await expect(video).toHaveCount(0);
	await expect(page.getByRole("button", { name: originalName!, exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

for (const format of ["png", "jpeg-empty-mime", "heic"] as const) {
	test(`imports and decodes a ${format} wallpaper`, async ({ page }) => {
		test.setTimeout(60000);
		await installDesktopBridge(page);
		await page.goto("/?windowType=editor");
		const add = page.getByRole("button", { name: "Add wallpaper", exact: true });
		await expect(add).toBeVisible({ timeout: 20000 });
		const chooser = page.waitForEvent("filechooser");
		await add.click();
		if (format === "png") {
			await (await chooser).setFiles({
				name: "background.PNG",
				mimeType: "image/png",
				buffer: Buffer.from(
					"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
					"base64",
				),
			});
		} else if (format === "heic") {
			await (await chooser).setFiles("tests/ui/fixtures/wallpaper.heic");
		} else {
			const { readFile } = await import("node:fs/promises");
			await (await chooser).setFiles({
				name: "background.JPEG",
				mimeType: "",
				buffer: await readFile("tests/ui/fixtures/recording-thumbnail.jpg"),
			});
		}
		const custom = page.getByRole("button", { name: "Custom wallpaper 1", exact: true });
		await expect(custom).toHaveAttribute("aria-pressed", "true", { timeout: 20000 });
		const image = custom.locator("img");
		await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
		if (format === "heic") await expect(image).toHaveAttribute("src", /^data:image\/png;/);
		await page.reload();
		await expect(custom).toHaveAttribute("aria-pressed", "true", { timeout: 20000 });
	});
}

test("the image picker routes a video wallpaper into the Video tab", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await page.evaluate(() => {
		window.electronAPI.importWallpaperVideo = async () => ({
			success: true,
			path: `${location.origin}/tests/ui/fixtures/background.webm`,
		});
	});
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Add wallpaper", exact: true }).click();
	await (await chooser).setFiles("tests/ui/fixtures/background.webm");
	await expect(
		page.getByRole("button", { name: "background.webm", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator('[data-background-panel="video"]')).toBeVisible();
	await expect
		.poll(() =>
			page
				.getByRole("button", { name: "background.webm", exact: true })
				.locator("video")
				.evaluate((video) => video.videoWidth),
		)
		.toBeGreaterThan(0);
});

test("a corrupt image does not add a broken wallpaper or change selection", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const original = page.locator('aside button[aria-pressed="true"]');
	await expect(original).toBeVisible({ timeout: 20000 });
	const name = await original.getAttribute("aria-label");
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Add wallpaper", exact: true }).click();
	await (await chooser).setFiles({
		name: "broken.png",
		mimeType: "image/png",
		buffer: Buffer.from("not an image"),
	});
	await expect(page.getByText("Could not open this wallpaper.", { exact: false })).toBeVisible();
	await expect(page.getByRole("button", { name: "Custom wallpaper 1", exact: true })).toHaveCount(
		0,
	);
	await expect(page.getByRole("button", { name: name!, exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});
