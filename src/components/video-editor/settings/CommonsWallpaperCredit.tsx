import { openExternalLink } from "@/components/feedback/FeedbackLinks";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { copyTextToClipboard } from "@/lib/clipboard";
import type { DownloadedCommonsWallpaper } from "@/lib/commonsWallpapers";
import { useSettingsTranslations } from "./useSettingsTranslations";

export function CommonsWallpaperCredit({ wallpaper }: { wallpaper: DownloadedCommonsWallpaper }) {
	const { tSettings } = useSettingsTranslations();
	const openFailed = tSettings("background.wallpaperLinkFailed", "Could not open Wikimedia link");
	const { title, creator, license, licenseUrl, pageUrl } = wallpaper;
	const attribution = `“${title}”${creator ? ` by ${creator}` : ""} · ${license} (${licenseUrl}) · ${pageUrl}`;

	return (
		<div className="mt-3 space-y-1 break-words text-xs text-muted-foreground">
			<p className="font-medium text-foreground">{title}</p>
			<p>
				{creator && `${creator} · `}
				<Button
					variant="link"
					className="inline-flex text-xs"
					onPress={() => void openExternalLink(licenseUrl, openFailed)}
				>
					{license}
				</Button>
			</p>
			<div className="flex flex-wrap gap-1">
				<Button
					size="sm"
					variant="ghost"
					onPress={() => void openExternalLink(pageUrl, openFailed)}
				>
					{tSettings("background.wallpaperSource", "Source")}
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onPress={() =>
						void copyTextToClipboard(attribution).then(
							() =>
								toast.success(
									tSettings("background.wallpaperCreditCopied", "Credit copied"),
								),
							() =>
								toast.error(
									tSettings(
										"background.wallpaperCreditFailed",
										"Could not copy credit",
									),
								),
						)
					}
				>
					{tSettings("background.copyWallpaperCredit", "Copy credit")}
				</Button>
			</div>
		</div>
	);
}
