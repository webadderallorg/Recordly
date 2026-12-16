import { useSyncExternalStore } from "react";
import { SettingsRow } from "@/components/video-editor/SettingsRow";
import { useI18n } from "@/contexts/I18nContext";
import {
	getPreviewProxyDiagnostic,
	subscribeToPreviewProxyDiagnostics,
} from "@/lib/preview-proxy/diagnostics";

const BACKENDS = {
	cache: "Cache",
	mediabunny: "Mediabunny · WebCodecs worker",
	"mediabunny-hdr": "Mediabunny · WebCodecs HDR → SDR",
	"ffmpeg-vaapi": "FFmpeg · VA-API (GPU)",
	"ffmpeg-cpu": "FFmpeg · CPU",
};

export function PreviewProxyDiagnostics() {
	const { t } = useI18n();
	const result = useSyncExternalStore(
		subscribeToPreviewProxyDiagnostics,
		getPreviewProxyDiagnostic,
	);
	const status = !result
		? t("settings.previewProxy.notRun", "No proxy prepared yet")
		: result.status === "ready"
			? BACKENDS[result.backend]
			: result.status === "fallback"
				? t("settings.previewProxy.original", "Using original video")
				: result.status === "preparing"
					? t("settings.previewProxy.preparing", "Preparing preview")
					: t("settings.previewProxy.canceled", "Preparation canceled");
	const details =
		result?.status === "fallback"
			? `${result.stage} · ${result.error}`
			: result?.status === "ready" && "fallback" in result
				? result.fallback
				: undefined;
	return (
		<div className="settings-group">
			<SettingsRow
				title={t("settings.previewProxy.title", "Preview proxy diagnostics")}
				stacked
			>
				<p className="text-sm text-muted-foreground" aria-live="polite">
					{status}
					{details ? ` · ${details}` : ""}
				</p>
			</SettingsRow>
		</div>
	);
}
