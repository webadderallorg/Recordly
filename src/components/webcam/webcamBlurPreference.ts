import { toast } from "@/components/ui/toast";
import { translate } from "@/i18n/runtime";
import type { WebcamBackgroundBlurSettings } from "@/lib/webcamBackgroundBlur";

export async function saveWebcamBlurPreference(
	webcamBackgroundBlur: WebcamBackgroundBlurSettings,
	isCurrent: () => boolean,
	onSaved?: () => void,
) {
	try {
		const result = await window.electronAPI.setRecordingPreferences({ webcamBackgroundBlur });
		if (result?.success) {
			if (isCurrent()) onSaved?.();
			return;
		}
	} catch (error) {
		console.warn("Could not save webcam blur preferences", error);
	}
	if (!isCurrent()) return;
	let retried = false;
	toast.warning(translate("settings.effects.webcamBackgroundBlur"), {
		id: "webcam-blur-save",
		description: translate("settings.application.updateFailed"),
		action: {
			label: translate("settings.application.retry"),
			onClick: () => {
				if (retried || !isCurrent()) return;
				retried = true;
				void saveWebcamBlurPreference(webcamBackgroundBlur, isCurrent, onSaved);
			},
		},
	});
}

// The sidebar and preset menu write the same preference in this editor window.
// A newer edit or a restored project invalidates both pending errors and retries.
let editorRevision = 0;
let pendingStrength: WebcamBackgroundBlurSettings | null = null;

export function invalidateEditorBlurRetry() {
	editorRevision++;
	pendingStrength = null;
}

// The slider can release after a preset, toggle or source change has superseded the drag.
export function previewEditorBlurStrength(value: WebcamBackgroundBlurSettings) {
	editorRevision++;
	pendingStrength = value;
}

export function commitEditorBlurStrength(amount: number) {
	if (pendingStrength?.amount === amount) void saveEditorBlurPreference(pendingStrength);
}

export function saveEditorBlurPreference(value: WebcamBackgroundBlurSettings) {
	invalidateEditorBlurRetry();
	const revision = editorRevision;
	return saveWebcamBlurPreference(value, () => revision === editorRevision);
}
