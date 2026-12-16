import { Button } from "@/components/ui/button";
import { useI18n } from "@/contexts/I18nContext";

export function PreviewProxyControl({
	ready,
	active,
	progress,
	failed,
	disabled,
	onClick,
}: {
	ready: boolean;
	active: boolean;
	progress: number | null;
	failed: boolean;
	disabled: boolean;
	onClick: () => void;
}) {
	const { t } = useI18n();
	const label =
		progress !== null
			? t("editor.playback.proxy.cancel", "Cancel proxy preparation")
			: active
				? t("editor.playback.proxy.original", "Use original videos")
				: ready
					? t("editor.playback.proxy.use", "Use preview proxies")
					: t("editor.playback.proxy.prepare", "Prepare preview proxies");
	const unavailable = t(
		"editor.playback.proxy.unavailable",
		"Proxy unavailable; using original videos.",
	);
	return (
		<div className="flex items-center gap-1">
			<Button
				variant={active ? "secondary" : "ghost"}
				size="sm"
				className="h-7 px-2 text-xs"
				aria-label={label}
				disabled={disabled}
				title={failed ? unavailable : label}
				onClick={onClick}
			>
				{progress === null ? label : `${Math.round(progress * 100)}% · ${label}`}
			</Button>
			{failed && (
				<span className="text-xs text-muted-foreground" role="status">
					{unavailable}
				</span>
			)}
		</div>
	);
}
