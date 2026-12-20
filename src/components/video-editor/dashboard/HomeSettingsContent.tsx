import { type ComponentProps, useRef, useState } from "react";
import { loadEditorPreferences, saveEditorPreferences } from "../editorPreferences";
import { ShortcutsConfigDialog } from "../ShortcutsConfigDialog";
import { AppSettings, appSettingsKeys } from "../settings/AppSettings";
import { developerMotionSettingsKeys } from "../settings/DeveloperMotionSettings";
import { pickSettingsProps, resolveSettingsPanelProps } from "../settings/settingsPanelDefaults";
import { appSettingsKeys as appHookKeys, useAppSettings } from "../settings/useAppSettings";

type Props = Pick<ComponentProps<typeof AppSettings>, "accountUser" | "onShowOnboarding">;

export default function HomeSettingsContent({ accountUser, onShowOnboarding }: Props) {
	const [preferences, setPreferences] = useState(loadEditorPreferences);
	const latest = useRef(preferences);
	const update =
		<Key extends keyof typeof preferences>(key: Key) =>
		(value: (typeof preferences)[Key]) => {
			latest.current = { ...latest.current, [key]: value };
			saveEditorPreferences({ [key]: value });
			setPreferences(latest.current);
		};
	const settings = resolveSettingsPanelProps({
		accountUser,
		onShowOnboarding,
		hideAppearance: true,
		advanced: true,
		...preferences,
		selected: preferences.wallpaper,
		onWallpaperChange: update("wallpaper"),
		onConnectZoomsChange: update("connectZooms"),
		onAutoApplyFreshRecordingAutoZoomsChange: update("autoApplyFreshRecordingAutoZooms"),
		onZoomInDurationMsChange: update("zoomInDurationMs"),
		onZoomOutDurationMsChange: update("zoomOutDurationMs"),
		onCursorSizeChange: update("cursorSize"),
		onCursorSmoothingChange: update("cursorSmoothing"),
		onCursorSpringStiffnessMultiplierChange: update("cursorSpringStiffnessMultiplier"),
		onCursorSpringDampingMultiplierChange: update("cursorSpringDampingMultiplier"),
		onCursorSpringMassMultiplierChange: update("cursorSpringMassMultiplier"),
		onCursorClickBounceChange: update("cursorClickBounce"),
		onCursorClickBounceDurationChange: update("cursorClickBounceDuration"),
		onCameraSpringStiffnessMultiplierChange: update("cameraSpringStiffnessMultiplier"),
		onCameraSpringDampingMultiplierChange: update("cameraSpringDampingMultiplier"),
		onCameraSpringMassMultiplierChange: update("cameraSpringMassMultiplier"),
	});
	const app = useAppSettings(pickSettingsProps(settings, appHookKeys));
	return (
		<>
			<AppSettings
				{...pickSettingsProps(settings, appSettingsKeys)}
				{...pickSettingsProps(settings, developerMotionSettingsKeys)}
				app={app}
			/>
			<ShortcutsConfigDialog />
		</>
	);
}
