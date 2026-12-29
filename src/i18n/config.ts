export const DEFAULT_LOCALE = "en" as const;

export const SUPPORTED_LOCALES = [
	"en",
	"es",
	"fr",
	"de",
	"it",
	"nl",
	"ko",
	"ja",
	"pt-BR",
	"ru",
	"vi",
	"zh-CN",
	"zh-TW",
	"tr",
] as const;

export const I18N_NAMESPACES = [
	"common",
	"launch",
	"editor",
	"timeline",
	"settings",
	"dialogs",
	"shortcuts",
	"onboarding",
	"billing",
	"ui",
	"capture",
	"editing",
	"native",
	"notifications",
	"support",
] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export type I18nNamespace = (typeof I18N_NAMESPACES)[number];
