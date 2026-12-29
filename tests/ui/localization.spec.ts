import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { SUPPORTED_LOCALES } from "../../src/i18n/config";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

function catalog(locale: string, namespace: string) {
	return JSON.parse(
		readFileSync(
			new URL(`../../src/i18n/locales/${locale}/${namespace}.json`, import.meta.url),
			"utf8",
		),
	);
}
const languageNames = [
	"English",
	"Español",
	"Français",
	"Deutsch",
	"Italiano",
	"Nederlands",
	"한국어",
	"日本語",
	"Português (Brasil)",
	"Русский",
	"Tiếng Việt",
	"简体中文",
	"繁體中文",
	"Türkçe",
];
const expectedUpgradeLabels: Record<(typeof SUPPORTED_LOCALES)[number], string> = {
	en: "Upgrade",
	es: "Mejorar plan",
	fr: "Changer d’offre",
	de: "Upgrade",
	it: "Passa al piano superiore",
	nl: "Upgraden",
	ko: "업그레이드",
	ja: "アップグレード",
	"pt-BR": "Fazer upgrade",
	ru: "Улучшить тариф",
	vi: "Nâng cấp",
	"zh-CN": "升级",
	"zh-TW": "升級",
	tr: "Yükselt",
};

test("the language field keeps its box while the highlight snaps between options", async ({
	page,
}) => {
	await installDesktopBridge(page);
	await page.addInitScript(() => {
		localStorage.setItem("recordly.locale", "en");
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			const animation = animate.apply(this, args);
			if (
				this.classList.contains("sliding-highlight") &&
				animation.id === "highlight-slide"
			) {
				const timing = animation.effect?.getTiming();
				this.setAttribute("data-test-slide-easing", timing?.easing ?? "");
			}
			return animation;
		};
	});
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	const trigger = page.locator(".settings-language-trigger");
	await expect(trigger).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await trigger.press("Enter");
	const list = page.getByRole("listbox");
	const highlight = list.locator("..").locator(".sliding-highlight");
	await list.getByRole("option", { name: "English", exact: true }).hover();
	await expect(highlight).toHaveAttribute("data-visible", "");
	const german = list.getByRole("option", { name: "Deutsch", exact: true });
	await german.hover();
	await expect(highlight).not.toHaveAttribute("data-test-slide-easing");
	await expect
		.poll(async () => {
			const [row, pill] = await Promise.all([german.boundingBox(), highlight.boundingBox()]);
			return row && pill ? Math.abs(row.y - pill.y) : Infinity;
		})
		.toBeLessThan(1);
});

test("language stays active when the native preference could not be saved", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		window.electronAPI.setAppLocale = async (locale) => {
			document.documentElement.dataset.nativeLocale = locale;
			return locale !== "de";
		};
	});
	await page.addInitScript(() => localStorage.setItem("recordly.locale", "en"));
	await page.goto("/?windowType=editor");
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await page.locator(".settings-language-trigger").click();
	await page.getByRole("option", { name: "Deutsch", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("lang", "de");
	await expect(page.locator("html")).toHaveAttribute("data-native-locale", "de");
	await expect(
		page.getByText(catalog("de", "settings").appPreferences.languageSaveFailed),
	).toBeVisible();
});

for (const [index, locale] of SUPPORTED_LOCALES.entries()) {
	test(`language selection updates editor, settings, library and pricing in ${locale}`, async ({
		page,
	}, info) => {
		test.setTimeout(90000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		const settings = catalog(locale, "settings");
		const ui = catalog(locale, "ui");
		const billing = catalog(locale, "billing");
		const common = catalog(locale, "common");
		const editor = catalog(locale, "editor");
		await installDesktopBridge(page);
		await installDesktopBridgeOverrides(page, () => {
			let preferences = {
				success: true,
				showInDock: true,
				hideWhileRecording: false,
				launchAtLogin: false,
				launchAtLoginSupported: true,
				platform: "darwin",
			};
			window.electronAPI.getApplicationPreferences = async () => preferences;
			window.electronAPI.setApplicationPreferences = async (patch) => {
				preferences = { ...preferences, ...patch };
				return preferences;
			};
			window.electronAPI.setAppLocale = async (locale) => {
				document.documentElement.dataset.nativeLocale = locale;
				return true;
			};
		});
		await page.addInitScript(() => localStorage.setItem("recordly.locale", "en"));
		await page.goto("/?windowType=editor");
		await page.getByRole("button", { name: "Settings", exact: true }).click();
		// The selector itself remains stable while all surrounding text changes.
		await page.locator(".settings-language-trigger").click();
		const languageMenu = page.getByRole("listbox");
		await expect(languageMenu.getByRole("option")).toHaveCount(SUPPORTED_LOCALES.length);
		for (const name of languageNames) {
			await expect(
				languageMenu
					.getByRole("option", { name, exact: true })
					.locator("svg[data-country]"),
			).toHaveAttribute("aria-hidden", "true");
		}
		if (locale === "en" || locale === "ja") {
			await languageMenu.screenshot({ path: info.outputPath(`languages-${locale}.png`) });
		}
		await page.getByRole("option", { name: languageNames[index], exact: true }).click();
		await expect(page.locator(".settings-language-trigger svg[data-country]")).toBeVisible();
		await expect(page.locator(".settings-language-trigger")).toContainText(
			languageNames[index],
		);
		await expect(page.locator("html")).toHaveAttribute("lang", locale);
		await expect(page.locator("html")).toHaveAttribute("data-native-locale", locale);
		expect(
			await page.evaluate(async () => {
				const { translate } = await import("/src/contexts/I18nContext.tsx");
				return translate("common.actions.cancel");
			}),
		).toBe(common.actions.cancel);
		expect(await page.evaluate(() => localStorage.getItem("recordly.locale"))).toBe(locale);
		await expect(page.getByText(common.app.language, { exact: true }).first()).toBeVisible();
		await expect(
			page
				.locator(".settings-language-field")
				.getByText(settings.appPreferences.languageDescription, { exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("tab", { name: settings.categories.general, exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("switch", { name: settings.application.showDock, exact: true }),
		).toBeVisible();
		const settingsDialog = page.getByRole("dialog", {
			name: settings.sections.settings,
			exact: true,
		});
		await settingsDialog.screenshot({ path: info.outputPath(`settings-${locale}.png`) });
		const selectedLanguage = page.locator(".settings-language-trigger .truncate");
		expect(
			await selectedLanguage.evaluate(
				(element) => element.scrollWidth <= element.clientWidth,
			),
		).toBe(true);
		const closeSettings = settingsDialog.locator('[data-slot="modal-close-trigger"]');
		await expect(closeSettings).toHaveAccessibleName(common.actions.close);
		await closeSettings.click();
		await expect(
			page.getByRole("button", { name: editor.project.renameTitle, exact: true }),
		).toHaveText("Untitled Project");
		await page.getByRole("button", { name: ui.home, exact: true }).click();
		const library = page.getByRole("dialog", { name: ui.projectsDashboard, exact: true });
		await expect(library).toBeVisible();
		await expect(
			library.getByRole("complementary", { name: ui.libraryNavigation }),
		).toBeVisible();
		const upgradeLabel = expectedUpgradeLabels[locale];
		expect(billing.upgradeButtonLabel).toBe(upgradeLabel);
		const escapedUpgradeLabel = upgradeLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const upgrade = library.getByRole("banner").getByRole("button", {
			name: new RegExp(`^${escapedUpgradeLabel}(?:, .+)?$`),
		});
		await expect(upgrade).toBeVisible();
		await expect(upgrade.getByText(upgradeLabel, { exact: true })).toBeVisible();
		await upgrade.click();
		const pricing = page.getByRole("dialog", { name: "Recordly Cloud", exact: true });
		await expect(pricing).toBeVisible();
		const pricingHeading = pricing.getByRole("heading", { level: 2 });
		await expect(pricingHeading).toBeVisible();
		await expect(pricingHeading).toHaveText(
			billing.upgradeHeading.replace("{{plus}}", "Cloud"),
		);
		await expect(pricing.getByText(billing.outcomeStorageTitle, { exact: true })).toBeVisible();
		await expect(pricing).not.toContainText(/\b(?:ui|billing|settings)\.[a-zA-Z]/);
		await page.setViewportSize({ width: 440, height: 820 });
		await pricing.screenshot({
			path: info.outputPath(`pricing-${locale}.png`),
			animations: "disabled",
		});
		const overflow = await pricing.evaluate((element) => ({
			width: element.clientWidth,
			scroll: element.scrollWidth,
			nodes: [...element.querySelectorAll("*")]
				.filter((node) => {
					const rect = node.getBoundingClientRect();
					return (
						rect.right > element.getBoundingClientRect().right + 2 &&
						getComputedStyle(node).position !== "absolute"
					);
				})
				.slice(0, 12)
				.map((node) => ({
					tag: node.tagName,
					class: node.className,
					text: node.textContent?.slice(0, 70),
					width: node.clientWidth,
					scroll: node.scrollWidth,
				})),
		}));
		expect(overflow.scroll, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.width);
	});
}

test("language changes synchronize between windows and survive reload", async ({
	page,
	context,
}) => {
	await installDesktopBridge(page);
	await page.goto("/?windowType=editor");
	const other = await context.newPage();
	await installDesktopBridge(other);
	await other.goto("/?windowType=editor");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await other.evaluate(() => localStorage.setItem("recordly.locale", "zh-TW"));
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
	await other.evaluate(() => localStorage.removeItem("recordly.locale"));
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("a fresh renderer origin restores the native saved app language", async ({ page }) => {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(page, () => {
		const getSetting = window.electronAPI.getAppSetting;
		window.electronAPI.getAppSetting = (key) =>
			key === "recordly.locale" ? "zh-TW" : getSetting(key);
	});
	await page.goto("/?windowType=editor");
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
	await expect(
		page.getByRole("button", { name: catalog("zh-TW", "ui").home, exact: true }),
	).toBeVisible();
});
