import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

async function recordHighlightMotion(page: Page) {
	await page.addInitScript(() => {
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			if (this.classList.contains("sliding-highlight")) {
				const options = args[1];
				const id = typeof options === "object" ? options.id : undefined;
				if (id === "highlight-enter" || id === "highlight-slide") {
					const counter =
						id === "highlight-enter" ? "data-enter-count" : "data-slide-count";
					this.setAttribute(counter, String(Number(this.getAttribute(counter)) + 1));
					if (typeof options === "object" && options.easing) {
						this.setAttribute("data-highlight-easing", options.easing);
					}
				}
			}
			return animate.apply(this, args);
		};
	});
}

test("the gray highlight slides across timeline controls and Add menu items", async ({ page }) => {
	await installDesktopBridge(page);
	await recordHighlightMotion(page);
	await page.goto("/?windowType=editor");
	const tools = page.locator(".editor-playback-tools");
	const toolbarHighlight = tools.locator(".sliding-highlight");
	const add = tools.getByRole("button", { name: "Add", exact: true });
	await expect(add).toBeVisible({ timeout: 20000 });
	await expect(tools).toHaveAttribute("data-sliding-highlight-ready", "");
	await add.hover();
	await expect(toolbarHighlight).toHaveAttribute("data-visible", "");
	await expect(toolbarHighlight).toHaveAttribute("data-enter-count", "1");
	await expect(toolbarHighlight).not.toHaveAttribute("data-slide-count");
	await tools.getByRole("button", { name: /^Add Zoom/ }).hover();
	await expect(toolbarHighlight).toHaveAttribute("data-slide-count", "1");
	await tools.getByRole("button", { name: "Suggest Zooms from Cursor" }).hover();
	await expect(toolbarHighlight).toHaveAttribute("data-slide-count", "2");
	await expect(toolbarHighlight).toHaveAttribute("data-enter-count", "1");

	await add.click();
	const menu = page.getByRole("menu");
	const menuHighlight = menu.locator("..").locator(".sliding-highlight");
	await menu.getByRole("menuitem", { name: "Import from Clips" }).hover();
	await expect(menuHighlight).toHaveAttribute("data-visible", "");
	await expect(menuHighlight).toHaveAttribute("data-enter-count", "1");
	await menu.getByRole("menuitem", { name: "Import from device…" }).hover();
	await expect(menuHighlight).toHaveAttribute("data-slide-count", "1");
	const audio = menu.getByRole("menuitem", { name: "Audio", exact: true });
	await audio.hover();
	await expect(menuHighlight).toHaveAttribute("data-slide-count", "2");
	await expect(menuHighlight).toHaveAttribute("data-highlight-easing", /^linear\(/);
	await page.keyboard.press("ArrowUp");
	await expect(menu.getByRole("menuitem", { name: "Annotation" })).toBeFocused();
	await expect(menuHighlight).toHaveAttribute("data-slide-count", "3");
	await expect(menuHighlight).not.toHaveAttribute("data-highlight-easing", /^linear\(/);

	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.keyboard.press("ArrowDown");
	await expect(audio).toBeFocused();
	await expect(menuHighlight).toHaveAttribute("data-slide-count", "3");
	const [highlightBounds, audioBounds] = await Promise.all([
		menuHighlight.boundingBox(),
		audio.boundingBox(),
	]);
	expect(highlightBounds!.y).toBeCloseTo(audioBounds!.y, 0);
	await page.keyboard.press("Escape");
	await expect(add).toBeFocused();
});

test("the gray Add button highlight enters from the pointer's approach", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const tools = page.locator(".editor-playback-tools");
	const add = tools.getByRole("button", { name: "Add", exact: true });
	const highlight = tools.locator(".sliding-highlight");
	await expect(add).toBeVisible({ timeout: 20000 });
	await highlight.evaluate((element) => {
		// Model input that was queued before the browser delivered it to the page.
		const getTimestamp = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp")!.get!;
		Object.defineProperty(PointerEvent.prototype, "timeStamp", {
			get() {
				return Number(getTimestamp.call(this)) - 250;
			},
		});
		const animate = element.animate.bind(element);
		element.animate = (...args) => {
			const animation = animate(...args);
			if (animation.id === "highlight-enter") {
				animation.pause();
				animation.currentTime = 32;
			}
			return animation;
		};
	});

	const box = (await add.boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	for (const side of [-1, 1]) {
		await page.mouse.move(x, y + side * 40);
		await expect(highlight).not.toHaveAttribute("data-visible");
		await page.mouse.move(x, y, { steps: 4 });
		await expect(highlight).toHaveAttribute("data-visible", "");
		const entry = (await highlight.boundingBox())!;
		expect(side * (entry.y + entry.height / 2 - y)).toBeGreaterThan(12);
		expect(
			await highlight.evaluate((element) => Number(getComputedStyle(element).opacity)),
		).toBeGreaterThan(0.75);
		await highlight.evaluate((element) => element.getAnimations()[0].finish());
		expect((await highlight.boundingBox())!.y).toBeCloseTo(box.y, 0);
	}

	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.mouse.move(x, y + 40);
	await expect(highlight).not.toHaveAttribute("data-visible");
	await add.hover();
	await expect(highlight).toHaveAttribute("data-visible", "");
	expect(await highlight.evaluate((element) => element.getAnimations().length)).toBe(0);
	expect((await highlight.boundingBox())!.y).toBeCloseTo(box.y, 0);
});

test("a gray hover spring leaves the selected editor pill's color intact", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const rail = page.getByRole("navigation", { name: "Editor tools" });
	const scene = rail.getByRole("radio", { name: "Scene" });
	const cursor = rail.getByRole("radio", { name: "Cursor" });
	const preview = rail.locator(".sliding-highlight[data-preview]");
	await expect(scene).toBeChecked({ timeout: 20000 });
	await scene.hover();
	const sceneBounds = (await scene.boundingBox())!;
	const cursorBounds = (await cursor.boundingBox())!;
	const blue = {
		x: sceneBounds.x + 8,
		y: sceneBounds.y + sceneBounds.height - 9,
		width: 4,
		height: 4,
	};
	const gray = { x: cursorBounds.x + 8, y: cursorBounds.y + 5, width: 4, height: 4 };
	const originalBlue = await page.screenshot({ clip: blue });
	const originalGray = await page.screenshot({ clip: gray });
	await preview.evaluate((element) => {
		const animate = element.animate.bind(element);
		element.animate = (...args) => {
			const animation = animate(...args);
			if (animation.id === "highlight-enter") {
				animation.pause();
				animation.currentTime = 0;
			}
			return animation;
		};
	});
	await cursor.hover();
	await expect(preview).toHaveAttribute("data-visible", "");
	const overlap = (await preview.boundingBox())!;
	expect(overlap.y).toBeLessThan(blue.y);
	expect(overlap.y + overlap.height).toBeGreaterThan(gray.y + gray.height);
	expect(await page.screenshot({ clip: blue })).toEqual(originalBlue);
	expect(await page.screenshot({ clip: gray })).not.toEqual(originalGray);

	// Verify the overlap would tint the blue pill if the cutout were missing.
	await preview.evaluate((element) => {
		element.parentElement!.style.maskImage = "none";
	});
	expect(await page.screenshot({ clip: blue })).not.toEqual(originalBlue);
});

test("the same highlight follows editor choices, Settings tabs and Home sort options", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await recordHighlightMotion(page);
	await page.goto("/?windowType=editor");

	const editorTools = page.getByRole("navigation", { name: "Editor tools" });
	const railHighlight = editorTools.locator('.sliding-highlight[data-selection="true"]');
	const railPreview = editorTools.locator(".sliding-highlight[data-preview]");
	const scene = editorTools.getByRole("radio", { name: "Scene" });
	const cursor = editorTools.getByRole("radio", { name: "Cursor" });
	await expect(scene).toBeChecked({
		timeout: 45000,
	});
	const presets = editorTools.getByRole("button", { name: "Open presets", exact: true });
	const settingsButton = editorTools.getByRole("button", { name: "Settings", exact: true });
	const footer = editorTools.locator(".sliding-highlight-group").filter({
		has: page.getByRole("button", { name: "Open presets", exact: true }),
	});
	await expect(
		page.locator(".editor-header").getByRole("button", { name: "Open presets" }),
	).toHaveCount(0);
	const [presetsBounds, dividerBounds, settingsBounds] = await Promise.all([
		presets.boundingBox(),
		footer.getByRole("separator").boundingBox(),
		settingsButton.boundingBox(),
	]);
	expect(dividerBounds!.y).toBeGreaterThan(presetsBounds!.y + presetsBounds!.height);
	expect(settingsBounds!.y).toBeGreaterThan(dividerBounds!.y + dividerBounds!.height);
	const footerGap = settingsBounds!.y - presetsBounds!.y - presetsBounds!.height;
	expect(footerGap).toBeGreaterThan(16);
	expect(footerGap).toBeLessThanOrEqual(32);
	await presets.hover();
	await settingsButton.hover();
	await expect(footer.locator(".sliding-highlight")).toHaveAttribute("data-slide-count", "1");
	await presets.click();
	await expect(page.getByRole("dialog", { name: "Presets", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(presets).toBeFocused();
	await expect(page.locator("[data-wallpaper-glass-theme] .sliding-highlight")).toHaveCount(0);

	await expect(railHighlight).toHaveAttribute("data-visible", "");
	await cursor.hover();
	await expect(railPreview).toHaveAttribute("data-enter-count", "1");
	await expect(railPreview).toHaveAttribute("data-highlight-easing", /^linear\(/);
	await expect(cursor).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await editorTools.getByRole("radio", { name: "Webcam" }).hover();
	await expect(railPreview).toHaveAttribute("data-slide-count", "1");
	await expect(scene).toBeChecked();
	await cursor.click();
	await expect(railHighlight).toHaveAttribute("data-slide-count", "1");
	await expect(railHighlight).not.toHaveAttribute("data-highlight-easing", /^linear\(/);
	await expect(cursor).toBeChecked();
	await expect(railPreview).not.toHaveAttribute("data-visible");
	await editorTools.getByRole("radio", { name: "Captions" }).click();
	// Selection slides however far it travels, so distant choices animate like neighbors.
	await expect(railHighlight).toHaveAttribute("data-slide-count", "2");

	await settingsButton.click();
	const settings = page.getByRole("dialog", { name: "Settings", exact: true });
	const tabs = settings.getByRole("tablist", { name: "Settings sections" });
	const tabHighlight = tabs.locator("..").locator(".sliding-highlight[data-selection]");
	await expect(tabHighlight).toHaveAttribute("data-visible", "");
	const tab = tabs.getByRole("tab", { selected: true });
	await tab.press("ArrowDown");
	await expect(tabHighlight).toHaveAttribute("data-slide-count", "1");
	await tabs.evaluate((list) => {
		list.style.maxHeight = "54px";
		list.style.overflowY = "auto";
		for (const item of list.querySelectorAll<HTMLElement>('[role="tab"]'))
			item.style.flexShrink = "0";
		list.scrollTop = 12;
	});
	await expect.poll(() => tabs.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
	await expect
		.poll(async () => {
			const tabBox = await tab.boundingBox();
			const highlightBox = await tabHighlight.boundingBox();
			return Math.abs(tabBox!.y - highlightBox!.y);
		})
		.toBeLessThan(1);
	await tab.evaluate((item) => {
		item.style.width = "max-content";
		item.style.alignSelf = "flex-start";
		const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
		for (let label = walker.nextNode(); label; label = walker.nextNode()) {
			if (!label.nodeValue?.trim()) continue;
			label.nodeValue += " preferences and options";
			break;
		}
	});
	await expect
		.poll(async () => {
			const tabBox = await tab.boundingBox();
			const highlightBox = await tabHighlight.boundingBox();
			return Math.abs(tabBox!.width - highlightBox!.width);
		})
		.toBeLessThan(1);
	await page.keyboard.press("Escape");

	await page.getByRole("button", { name: "Home", exact: true }).click();
	await page.getByRole("button", { name: "Sort projects" }).click();
	const sortMenu = page.getByRole("menu", { name: "Sort projects" });
	const sortOptions = sortMenu.getByRole("menuitemradio");
	const sortHighlight = sortMenu.locator("..").locator(".sliding-highlight");
	await sortOptions.first().hover();
	await expect(sortHighlight).toHaveAttribute("data-visible", "");
	await sortOptions.last().hover();
	await expect(sortHighlight).toHaveAttribute("data-slide-count", "1");
	await expect(sortHighlight).toHaveAttribute("data-highlight-easing", /^linear\(/);
});

test("Home highlights follow borderless navigation, folders, and filters", async ({ page }) => {
	await installDesktopBridge(page);
	await page.addInitScript(() => {
		localStorage.setItem(
			"recordly.project-folders.v1",
			JSON.stringify([
				{ id: "work", name: "Work", color: "#759bd2", paths: [] },
				{ id: "personal", name: "Personal", color: "#de85ac", paths: [] },
				{ id: "archive", name: "Archive", color: "#9ca3af", paths: [] },
			]),
		);
	});
	await recordHighlightMotion(page);
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const home = page.getByRole("dialog", { name: "Projects dashboard" });
	const navigation = home.getByRole("navigation").filter({ hasText: "Shared links" });
	await navigation.getByRole("button", { name: "Shared links" }).hover();
	await expect(navigation.locator(".sliding-highlight[data-preview]")).toHaveAttribute(
		"data-highlight-easing",
		/^linear\(/,
	);
	await expect(navigation.getByRole("button", { name: "Home", exact: true })).toHaveAttribute(
		"aria-current",
		"page",
	);

	const week = home.getByRole("button", { name: "Last 7 days" });
	const month = home.getByRole("button", { name: "Last 30 days" });
	const filters = week.locator("..");
	const filterPreview = filters.locator(".sliding-highlight[data-preview]");
	await week.hover();
	await month.hover();
	await expect(filterPreview).toHaveAttribute("data-slide-count", "1");
	await month.click();
	await expect(month).toHaveAttribute("aria-pressed", "true");
	await expect(filterPreview).not.toHaveAttribute("data-visible");

	const actions = home.getByRole("button", { name: "Select projects" }).locator("..");
	await actions.getByRole("button", { name: "Select projects" }).hover();
	await actions.getByRole("button", { name: "Clean up" }).hover();
	await expect(actions.locator(".sliding-highlight")).toHaveAttribute("data-slide-count", "1");
	await expect(
		home
			.getByRole("button", { name: "Import", exact: true })
			.locator("..")
			.locator(".sliding-highlight"),
	).toHaveCount(0);

	const work = home.getByRole("button", { name: "Work", exact: true });
	const archive = home.getByRole("button", { name: "Archive", exact: true });
	const folders = home.locator('[data-project-drop-target="work"]').locator("..");
	await work.hover();
	await archive.hover();
	const folderPreview = folders.locator(".sliding-highlight[data-preview]");
	await expect(folderPreview).toHaveAttribute("data-slide-count", "1");
	await archive.click();
	await expect(archive).toHaveAttribute("aria-current", "page");
	await expect(folderPreview).not.toHaveAttribute("data-visible");
});

test("advanced controls preserve values and remember each section's view", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.getCurrentRecordingSession = async () => ({
			success: true,
			session: {
				videoPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
				webcamPath: `${location.origin}/tests/ui/fixtures/preview.mp4`,
				timeOffsetMs: 0,
			},
		});
	});
	await page.goto("/?windowType=editor");
	const advanced = page.getByRole("switch", { name: "Advanced settings" });
	await expect(advanced).toBeVisible({ timeout: 20000 });
	await expect(page.getByRole("switch", { name: "Link padding sides" })).toHaveCount(0);
	const blur = page.getByRole("slider", { name: "Blur", exact: true });
	await expect(blur).toBeVisible();
	await blur.focus();
	await page.keyboard.press("ArrowRight");
	const value = await blur.inputValue();
	await page.locator("aside").getByText("Advanced", { exact: true }).click();
	await expect(page.getByRole("switch", { name: "Link padding sides" })).toBeVisible();
	await page.getByRole("radio", { name: "Webcam", exact: true }).click();
	await expect(advanced).not.toBeChecked();
	await page
		.getByRole("grid", { name: "Shape", exact: true })
		.getByRole("row", { name: "Square", exact: true })
		.click();
	await expect(page.getByRole("slider", { name: "Webcam Height" })).toHaveCount(0);
	await page.locator("aside").getByText("Advanced", { exact: true }).click();
	await expect(page.getByRole("slider", { name: "Webcam Height" })).toBeAttached();
	await page.screenshot({
		path: "test-results/editor-webcam-advanced.png",
		animations: "disabled",
	});
	await page.getByRole("radio", { name: "Scene", exact: true }).click();
	await expect(advanced).toBeChecked();
	await expect(blur).toHaveValue(value);
	await page.locator("aside").getByText("Advanced", { exact: true }).click();
	await expect(blur).toHaveValue(value);
	await page.getByRole("row", { name: "Colors", exact: true }).click();
	await page.getByRole("button", { name: "Add custom color", exact: true }).click();
	await page.getByRole("textbox", { name: "Hex color", exact: true }).fill("#27AE60");
	await page.keyboard.press("Tab");
	await expect(page.getByRole("textbox", { name: "Hex color", exact: true })).toHaveValue(
		"#27AE60",
	);
	await page
		.getByRole("dialog", { name: "Custom color", exact: true })
		.getByRole("button", { name: "Add", exact: true })
		.click();
	await expect(
		page.getByRole("button", { name: "Background color #27AE60", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("button", { name: "Add custom color", exact: true }).click();
	await expect(page.getByRole("textbox", { name: "Hex color", exact: true })).toHaveValue(
		"#27AE60",
	);
	await page.screenshot({ path: "test-results/editor-color-picker.png", animations: "disabled" });
});

test("header breadcrumb fits long names, native chrome and compact windows", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toBeVisible({
		timeout: 20000,
	});
	await page.getByRole("button", { name: "Rename project" }).click();
	await page
		.getByRole("textbox", { name: "Project name" })
		.fill("A very long project title that should truncate and never cover the toolbar");
	// Validate the editing state as well as the display state.
	for (const width of [1440, 1280, 800]) {
		await page.setViewportSize({ width, height: width === 800 ? 600 : 800 });
		for (const trafficLightsVisible of [false, true]) {
			await page.evaluate(
				(visible) =>
					window.dispatchEvent(
						new CustomEvent("test-window-chrome", {
							detail: { trafficLightsVisible: visible },
						}),
					),
				trafficLightsVisible,
			);
			await expect(page.locator(".editor-header-start")).toHaveCSS(
				"padding-left",
				trafficLightsVisible ? "76px" : "0px",
			);
			const header = await page.locator(".editor-header").boundingBox();
			const dividers = await page.locator(".editor-header").getByRole("separator").all();
			expect(dividers).toHaveLength(1);
			await expect(
				page.locator(".editor-header-start").getByText("/", { exact: true }),
			).toHaveAttribute("aria-hidden", "true");
			for (const divider of dividers) {
				const box = await divider.boundingBox();
				expect(box!.height).toBe(20);
				expect(
					Math.abs(box!.y + box!.height / 2 - (header!.y + header!.height / 2)),
				).toBeLessThanOrEqual(1);
			}
			const stage = await page.locator(".editor-preview-stage").boundingBox();
			const frame = await page.locator(".editor-preview-frame").boundingBox();
			expect(
				Math.abs(stage!.x + stage!.width / 2 - frame!.x - frame!.width / 2),
			).toBeLessThan(1);
			expect(
				Math.abs(stage!.y + stage!.height / 2 - frame!.y - frame!.height / 2),
			).toBeLessThan(1);
			const boxes = await Promise.all(
				[".editor-header-start", ".editor-header-title", ".editor-header-end"].map(
					(selector) => page.locator(selector).boundingBox(),
				),
			);
			const [left, center, right] = boxes;
			expect(center!.x).toBeGreaterThan(left!.x);
			expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
			expect(center!.x + center!.width).toBeLessThanOrEqual(right!.x);
			expect(center!.width).toBeGreaterThanOrEqual(120);
			await expect(page.getByRole("button", { name: "Clips", exact: true })).toHaveCount(0);
			const buttons = await page.locator(".editor-playback button").evaluateAll((nodes) =>
				nodes
					.filter((n) => n.getBoundingClientRect().width > 0)
					.map((n) => {
						const r = n.getBoundingClientRect();
						return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
					}),
			);
			for (let i = 0; i < buttons.length; i++)
				for (let j = i + 1; j < buttons.length; j++) {
					const a = buttons[i],
						b = buttons[j];
					expect(
						a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y,
					).toBe(true);
				}
			const playbackBounds = (await page.locator(".editor-playback").boundingBox())!;
			for (const button of buttons) {
				expect(button.x).toBeGreaterThanOrEqual(playbackBounds.x);
				expect(button.right).toBeLessThanOrEqual(playbackBounds.x + playbackBounds.width);
				expect(
					Math.abs(
						(button.y + button.bottom) / 2 - (buttons[0].y + buttons[0].bottom) / 2,
					),
				).toBeLessThan(1);
			}
			await expect(
				page.getByRole("button", { name: "Publish", exact: true }),
			).toBeInViewport();
			await expect(page.getByRole("button", { name: "Play", exact: true })).toBeInViewport();
		}
		await page.screenshot({
			path: `test-results/editor-layout-${width}.png`,
			animations: "disabled",
		});
	}
	await page.keyboard.press("Escape");
	await expect(page.getByRole("button", { name: "Rename project" })).toBeFocused();
	const update = page.getByRole("button", { name: "Update available", exact: true });
	await expect(update.locator("..")).toHaveAttribute("title", "Update available");
	await page.locator(".editor-header").screenshot({
		path: test.info().outputPath("compact-editor-header.png"),
		animations: "disabled",
	});
	await update.press("Enter");
	await expect(page.getByRole("dialog", { name: "App update", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(update).toBeFocused();
});

test("the transport highlight skips Play and Pause while keeping keyboard focus visible", async ({
	page,
}) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator("[data-preview-overlay]")).toBeVisible({ timeout: 20000 });
	const transport = page.locator(".editor-playback-center");
	const highlight = transport.locator(".sliding-highlight");
	const play = transport.getByRole("button", { name: "Play", exact: true });
	const pause = transport.getByRole("button", { name: "Pause", exact: true });
	const skipBack = transport.getByRole("button", { name: "Skip Back" });
	const skipForward = transport.getByRole("button", { name: "Skip Forward" });

	await skipBack.hover();
	await expect(highlight).toHaveAttribute("data-visible", "");
	await play.hover();
	await expect(highlight).not.toHaveAttribute("data-visible");
	await play.click();
	await expect(pause).toHaveAttribute("data-hovered", "true");
	await expect(highlight).not.toHaveAttribute("data-visible");
	await pause.click();
	await expect(play).toBeVisible();
	await skipForward.hover();
	await expect(highlight).toHaveAttribute("data-visible", "");

	await page.mouse.move(0, 0);
	await skipBack.focus();
	await page.keyboard.press("Tab");
	await expect(play).toBeFocused();
	await expect(play).toHaveAttribute("data-focus-visible", "true");
	await expect(play).not.toHaveCSS("box-shadow", "none");
	await expect(highlight).not.toHaveAttribute("data-visible");
});

test("playback controls fit and zoom the timeline in compact windows", async ({ page }) => {
	test.setTimeout(60_000);
	await installDesktopBridge(page);
	await page.addInitScript(() => localStorage.setItem("recordly.theme", "dark"));
	await page.goto("/?windowType=editor");

	const bar = page.locator(".editor-playback");
	const tools = bar.locator(".editor-playback-tools");
	const transport = bar.locator(".editor-playback-center");
	const controls = bar.locator(".editor-playback-volume");
	const zoom = controls.getByRole("slider", { name: "Zoom Timeline" });
	await expect(zoom).toBeEnabled({ timeout: 20000 });
	await expect(zoom).toHaveAttribute("aria-valuetext", "0%");
	await expect(controls.getByText("0%", { exact: true })).toBeVisible();

	for (const width of [1100, 1000, 800]) {
		await page.setViewportSize({ width, height: 600 });
		const [barBox, toolsBox, transportBox, controlsBox] = await Promise.all(
			[bar, tools, transport.locator(":scope > div"), controls].map((group) =>
				group.boundingBox(),
			),
		);
		expect(toolsBox!.x + toolsBox!.width).toBeLessThanOrEqual(transportBox!.x);
		expect(transportBox!.x + transportBox!.width).toBeLessThanOrEqual(controlsBox!.x);
		expect(controlsBox!.x + controlsBox!.width).toBeLessThanOrEqual(barBox!.x + barBox!.width);
	}

	const clip = page.locator('[data-variant="clip"]');
	await expect(clip).toBeVisible({ timeout: 20000 });
	const clipWidth = async () => (await clip.boundingBox())!.width;
	const initialWidth = await clipWidth();
	const thumbMarker = zoom.locator(".editor-timeline-zoom-thumb");
	const fillColor = await zoom
		.locator(".editor-timeline-zoom-fill")
		.evaluate((fill) => getComputedStyle(fill).backgroundColor);
	await expect(thumbMarker).toHaveCSS("background-color", fillColor);
	const thumb = (await thumbMarker.boundingBox())!;
	const slider = (await zoom.boundingBox())!;
	await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
	await page.mouse.down();
	await page.mouse.move(slider.x + slider.width / 2, slider.y - 12, { steps: 8 });
	await expect(zoom).not.toHaveAttribute("aria-valuetext", "0%");
	await expect.poll(clipWidth).toBeGreaterThan(initialWidth);
	await page.mouse.up();
	const draggedZoom = Number(await zoom.getAttribute("aria-valuenow"));
	const valueText = (await zoom.getAttribute("aria-valuetext"))!;
	await expect(controls.getByText(valueText, { exact: true })).toBeVisible();
	await zoom.press("ArrowRight");
	await expect
		.poll(async () => Number(await zoom.getAttribute("aria-valuenow")))
		.toBeGreaterThan(draggedZoom);
	await zoom.press("Home");
	await expect(zoom).toHaveAttribute("aria-valuetext", "0%");
	await expect(zoom).toHaveCSS("outline-style", "none");
	await expect(thumbMarker).toHaveCSS("scale", "none");
	await expect(thumbMarker).toHaveCSS("background-color", fillColor);
	await expect.poll(clipWidth).toBeCloseTo(initialWidth, 0);
	await zoom.press("End");
	await expect(zoom).toHaveAttribute("aria-valuetext", "100%");
	await expect.poll(clipWidth).toBeGreaterThan(initialWidth);
	await zoom.click({ position: { x: slider.width / 4, y: slider.height / 2 } });
	await expect
		.poll(async () => Number(await zoom.getAttribute("aria-valuenow")))
		.toBeLessThan(draggedZoom);
});

test("header name edits directly without a selection box and saves on blur", async ({ page }) => {
	await installDesktopBridge(page);
	await page.addInitScript(() => {
		window.electronAPI.saveProjectFileNamed = async (_data, name) => ({
			success: true,
			path: `/projects/${name}.recordly`,
		});
	});
	await page.goto("/?windowType=editor");
	await expect(page.getByRole("button", { name: "Rename project" })).toContainText(
		"Untitled Project",
		{ timeout: 30000 },
	);
	await expect(page.locator('[data-variant="clip"]')).toHaveCount(1);
	await expect(page.getByLabel("Loading preview")).toHaveCount(0);
	const title = page.getByRole("button", { name: "Rename project" });
	const originalTextBox = (await title.locator("span").boundingBox())!;
	await title.click();
	const input = page.getByRole("textbox", { name: "Project name" });
	await expect(input).toBeFocused();
	await expect(input).toHaveCSS("outline-style", "none");
	await expect(input).toHaveCSS("border-top-width", "0px");
	await expect(input).toHaveCSS("box-shadow", "none");
	await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect
		.poll(() =>
			input.evaluate((node: HTMLInputElement) => node.selectionStart === node.selectionEnd),
		)
		.toBe(true);
	expect((await input.boundingBox())!.x).toBeCloseTo(originalTextBox.x, 0);
	await input.fill("Launch demo");
	await input.press("Tab");
	await expect(page.getByRole("button", { name: "Rename project" })).toContainText("Launch demo");
	await expect(title).toHaveAccessibleDescription("Launch demo");
	await title.press("Enter");
	await expect(input).toBeFocused();
	await expect(input).toHaveCSS("outline-style", "solid");
	await input.fill("Discard this");
	await input.press("Escape");
	await expect(title).toContainText("Launch demo");
	await expect(title).toBeFocused();
});

test("new zoom blocks default to 1.8x", async ({ page }) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Add Zoom (Z)", exact: true }).click();
	await page.locator('[data-variant="zoom"] .timeline-block').first().click();
	await expect(page.getByRole("row", { name: "1.8×", exact: true })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("the timeline expand control stays hidden with three or fewer tracks", async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="clip"]')).toBeVisible({ timeout: 20000 });
	await expect(page.getByRole("button", { name: "Expand Timeline", exact: true })).toHaveCount(0);
});

test("the timeline can expand for editing and return to its default height", async ({ page }) => {
	await page.setViewportSize({ width: 1000, height: 700 });
	await installDesktopBridge(page, "filmstrip.mp4");
	await installDesktopBridgeOverrides(page, () => {
		const videoPath = location.origin + "/tests/ui/fixtures/filmstrip.mp4";
		const note = (id: string, trackIndex: number) => ({
			id,
			startMs: 500,
			endMs: 1500,
			type: "text",
			content: id,
			position: { x: 20, y: 20 },
			trackIndex,
		});
		window.electronAPI.loadCurrentProjectFile = async () => ({
			success: true,
			path: "/projects/tracks.recordly",
			project: {
				version: 2,
				videoPath,
				editor: {
					clipRegions: [{ id: "clip-1", startMs: 0, endMs: 6000, speed: 1 }],
					annotationRegions: [note("annotation-1", 0), note("annotation-2", 1)],
				},
			},
		});
	});
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="clip"]')).toBeVisible({ timeout: 20000 });

	const panel = page.locator("[data-timeline-panel]");
	const height = async () => (await panel.boundingBox())!.height;
	const defaultHeight = await height();
	const expand = page.getByRole("button", { name: "Expand Timeline", exact: true });
	await expect(expand).toBeVisible();
	await expand.focus();
	await page.keyboard.press("Enter");

	const collapse = page.getByRole("button", { name: "Collapse Timeline", exact: true });
	await expect(collapse).toHaveAttribute("aria-expanded", "true");
	await expect.poll(height).toBeGreaterThan(defaultHeight + 70);
	await expect(page.locator(".editor-preview-stage")).toBeVisible();
	await collapse.click();
	await expect(expand).toHaveAttribute("aria-expanded", "false");
	await expect.poll(height).toBe(defaultHeight);
});
