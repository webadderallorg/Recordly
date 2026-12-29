import { Button, Select as HeroSelect, Label, ListBox } from "@heroui/react";
import { AccountSettings } from "@/components/auth/AccountSettings";
import { ApplicationSettings } from "@/components/auth/ApplicationSettings";
import { RecordingPermissionsSettings } from "@/components/auth/RecordingPermissionsSettings";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { LanguageFlag } from "@/components/ui/language-flag";
import { SlidingListBox } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "@/components/video-editor/SettingsRow";
import { SettingsCategory, SettingsSections } from "@/components/video-editor/SettingsSections";
import { useI18n } from "@/contexts/I18nContext";
import type { AppLocale } from "@/i18n/config";
import { SUPPORTED_LOCALES } from "@/i18n/config";

import { DeveloperMotionSettings, developerMotionSettingsKeys } from "./DeveloperMotionSettings";
import { MotionPresetCards } from "./MotionPresetCards";
import { PreviewProxyDiagnostics } from "./PreviewProxyDiagnostics";
import { SectionLabel } from "./SettingsSectionLabel";
import { ShortcutsSettingsSection } from "./ShortcutsSettingsSection";
import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import { pickSettingsProps } from "./settingsPanelDefaults";
import type { useAppSettings } from "./useAppSettings";
import { StorageLocationsSettings } from "./StorageLocationsSettings";
import { useSettingsTranslations } from "./useSettingsTranslations";

const APP_LANGUAGE_LABELS: Record<AppLocale, string> = {
	en: "English",
	es: "Español",
	fr: "Français",
	de: "Deutsch",
	it: "Italiano",
	nl: "Nederlands",
	ko: "한국어",
	ja: "日本語",
	"pt-BR": "Português (Brasil)",
	ru: "Русский",
	vi: "Tiếng Việt",
	"zh-CN": "简体中文",
	"zh-TW": "繁體中文",
	tr: "Türkçe",
};

export const appSettingsKeys = [
	"accountUser",
	"onShowOnboarding",
	"hideAppearance",
	"advanced",
	"connectZooms",
	"onConnectZoomsChange",
	"autoApplyFreshRecordingAutoZooms",
	"onAutoApplyFreshRecordingAutoZoomsChange",
] as const;
type Props = Pick<ResolvedSettingsPanelProps, (typeof appSettingsKeys)[number]> &
	Pick<ResolvedSettingsPanelProps, (typeof developerMotionSettingsKeys)[number]> & {
		app: ReturnType<typeof useAppSettings>;
	};
export function AppSettings(props: Props) {
	const {
		accountUser,
		onShowOnboarding,
		hideAppearance,
		advanced,
		connectZooms,
		onConnectZoomsChange,
		autoApplyFreshRecordingAutoZooms,
		onAutoApplyFreshRecordingAutoZoomsChange,
	} = props;
	const { tSettings, t } = useSettingsTranslations();
	const {
		experimentalUpdatesEnabled,
		updateChannelLoadFailed,
		loadExperimentalUpdatesPreference,
		savingExperimentalUpdates,
		updateExperimentalUpdatesPreference,
		activeMotionPresetId,
		applyMotionPreset,
		themePreference,
		setThemePreference,
	} = props.app;
	const { locale, setLocale } = useI18n();
	const showDevMotionControls = import.meta.env.DEV;
	const showUpdateChannel =
		typeof experimentalUpdatesEnabled === "boolean" || updateChannelLoadFailed;
	return (
		<SettingsSections
			categories={
				advanced
					? [
							"general",
							"storage",
							"shortcuts",
							"account",
							"permissions",
							"motion",
							...(showUpdateChannel ? ["updates" as const] : []),
							...(showDevMotionControls ? ["developer" as const] : []),
						]
					: ["general", "storage", "shortcuts", "account", "permissions", "motion"]
			}
		>
			<SettingsCategory category="account">
				<AccountSettings key={accountUser?.id ?? "signed-out"} user={accountUser} />
			</SettingsCategory>
			<SettingsCategory category={["permissions", "recording"]}>
				<RecordingPermissionsSettings
					onReview={onShowOnboarding ? () => onShowOnboarding() : undefined}
				/>
			</SettingsCategory>
			<SettingsCategory category="general">
				{!hideAppearance && (
					<SettingsRow title={t("editor.theme.appearance", "Appearance")} stacked>
						<ChoiceGroup
							type="single"
							aria-label={t("editor.theme.appearance", "Appearance")}
							value={themePreference}
							onValueChange={(value) => {
								if (value === "light" || value === "dark" || value === "system")
									setThemePreference(value);
							}}
							fullWidth
							size="sm"
						>
							<ChoiceItem value="light" className="flex-1">
								{t("editor.theme.light", "Light")}
							</ChoiceItem>
							<ChoiceItem value="dark" className="flex-1">
								{t("editor.theme.dark", "Dark")}
							</ChoiceItem>
							<ChoiceItem value="system" className="flex-1">
								{t("editor.theme.system", "System")}
							</ChoiceItem>
						</ChoiceGroup>
					</SettingsRow>
				)}

				<HeroSelect
					variant="secondary"
					aria-label={t("common.app.language", "Language")}
					value={locale}
					onChange={(key) => {
						const nextLocale = String(key) as AppLocale;
						if (SUPPORTED_LOCALES.includes(nextLocale)) setLocale(nextLocale);
					}}
					className="settings-language-field settings-group"
				>
					<SettingsRow
						title={t("common.app.language", "Language")}
						descriptionInline
						description={t(
							"settings.appPreferences.languageDescription",
							"Choose the language used throughout Recordly.",
						)}
					>
						<HeroSelect.Trigger className="settings-language-trigger h-9 w-full text-sm">
							<HeroSelect.Value>
								<span className="flex min-w-0 items-center gap-2">
									<LanguageFlag locale={locale} />
									<span className="truncate">{APP_LANGUAGE_LABELS[locale]}</span>
								</span>
							</HeroSelect.Value>
							<HeroSelect.Indicator />
						</HeroSelect.Trigger>
					</SettingsRow>
					<HeroSelect.Popover className="settings-language-popover max-h-80">
						<SlidingListBox>
							{SUPPORTED_LOCALES.map((candidateLocale) => (
								<ListBox.Item
									key={candidateLocale}
									id={candidateLocale}
									textValue={APP_LANGUAGE_LABELS[candidateLocale]}
								>
									<LanguageFlag locale={candidateLocale} />
									<Label>{APP_LANGUAGE_LABELS[candidateLocale]}</Label>
									<ListBox.ItemIndicator />
								</ListBox.Item>
							))}
						</SlidingListBox>
					</HeroSelect.Popover>
				</HeroSelect>
				<ApplicationSettings />
			</SettingsCategory>
			<SettingsCategory category="updates">
				{advanced && showUpdateChannel && (
					<section className="flex flex-col gap-4">
						<SectionLabel>{tSettings("updates.title", "Updates")}</SectionLabel>
						<SettingsRow
							title={tSettings("updates.experimental", "Experimental updates")}
							description={tSettings(
								"updates.experimentalDescription",
								"This is the front line of user testing - highly experimental so expect bugs",
							)}
						>
							{updateChannelLoadFailed ? (
								<Button
									size="sm"
									variant="secondary"
									onPress={() => void loadExperimentalUpdatesPreference()}
								>
									{tSettings(
										"updates.loadFailed",
										"Could not load the update channel. Try again.",
									)}
								</Button>
							) : (
								<Switch
									checked={experimentalUpdatesEnabled === true}
									disabled={savingExperimentalUpdates}
									onCheckedChange={(enabled) =>
										void updateExperimentalUpdatesPreference(enabled)
									}
									aria-label={tSettings(
										"updates.experimental",
										"Experimental updates",
									)}
								/>
							)}
						</SettingsRow>
					</section>
				)}
			</SettingsCategory>
			<SettingsCategory category="motion">
				<section className="flex flex-col gap-6">
					<div className="settings-group">
						<SettingsRow
							title={tSettings("appPreferences.autoZoom", "Automatically add zooms")}
							descriptionInline
							description={tSettings(
								"appPreferences.autoZoomDescription",
								"Add zooms on new recordings. Turning this off won't remove existing zooms.",
							)}
						>
							<Switch
								aria-label={tSettings(
									"appPreferences.autoZoom",
									"Automatically add zooms",
								)}
								checked={autoApplyFreshRecordingAutoZooms}
								onCheckedChange={onAutoApplyFreshRecordingAutoZoomsChange}
							/>
						</SettingsRow>
						<SettingsRow
							title={tSettings("effects.connectZooms", "Connect neighboring zooms")}
							descriptionInline
							description={tSettings(
								"effects.connectZoomsDescription",
								"Smooth consecutive zoom regions into a continuous camera move.",
							)}
						>
							<Switch
								aria-label={tSettings(
									"effects.connectZooms",
									"Connect neighboring zooms",
								)}
								checked={connectZooms}
								onCheckedChange={onConnectZoomsChange}
							/>
						</SettingsRow>
					</div>
				</section>

				<section className="settings-motion-section flex flex-col">
					<MotionPresetCards
						title={tSettings("effects.motionPresetsTitle", "Presets")}
						description={tSettings(
							"appPreferences.motionPresetScope",
							"Applying a preset replaces zoom timing, cursor size, smoothing and click bounce. Preview each movement below.",
						)}
						activePresetId={activeMotionPresetId}
						onApply={applyMotionPreset}
						tSettings={tSettings}
					/>
				</section>
			</SettingsCategory>
			<SettingsCategory category="storage">
				<section className="flex flex-col gap-4">
					<SectionLabel>{tSettings("storage.title", "Storage locations")}</SectionLabel>
					<p className="text-xs leading-relaxed text-muted">
						{tSettings(
							"storage.description",
							"Choose where Recordly saves each kind of file. New files use the folder you pick; existing files stay where they are.",
						)}
					</p>
					<StorageLocationsSettings />
				</section>
			</SettingsCategory>
			<SettingsCategory category="shortcuts">
				<ShortcutsSettingsSection />
			</SettingsCategory>
			<SettingsCategory category="developer">
				<PreviewProxyDiagnostics />
				<DeveloperMotionSettings
					{...pickSettingsProps(props, developerMotionSettingsKeys)}
				/>
			</SettingsCategory>
		</SettingsSections>
	);
}
