import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "../SettingsRow";
import {
	getPreviewUploadPreference,
	setPreviewUploadPreference,
} from "../videoPlayback/previewUploadPreference";
import { useSettingsTranslations } from "./useSettingsTranslations";

export function PreviewUploadSetting() {
	const { tSettings } = useSettingsTranslations();
	const [enabled, setEnabled] = useState(getPreviewUploadPreference);
	const [failed, setFailed] = useState(false);
	const label = tSettings("preview.upload", "Experimental WebGL2 playback");
	return (
		<div className="settings-group">
			<SettingsRow
				title={label}
				descriptionInline
				description={tSettings(
					"preview.uploadHint",
					"Try a different way to display video frames. Restart Recordly to apply. Exports are unaffected.",
				)}
			>
				<Switch
					aria-label={label}
					checked={enabled}
					onCheckedChange={(next) => {
						const saved = setPreviewUploadPreference(next);
						setFailed(!saved);
						if (saved) setEnabled(next);
					}}
				/>
			</SettingsRow>
			{failed && (
				<p role="alert" className="text-sm text-danger">
					{tSettings("preview.saveFailed", "Could not save this playback setting.")}
				</p>
			)}
		</div>
	);
}
