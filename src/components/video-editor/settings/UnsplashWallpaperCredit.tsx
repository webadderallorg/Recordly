import { openExternalLink } from "@/components/feedback/FeedbackLinks";
import type { UnsplashWallpaper } from "@/lib/unsplashWallpapers";
import { useSettingsTranslations } from "./useSettingsTranslations";

/** Required in-app Unsplash credit; one link to the original photo page. */
export function UnsplashWallpaperCredit({ photo }: { photo: UnsplashWallpaper }) {
	const { tSettings } = useSettingsTranslations();
	const label = tSettings(
		"background.unsplashPhotoCredit",
		"Photo by {{photographer}} on {{source}}",
		{ photographer: photo.artist, source: "Unsplash" },
	);
	return (
		<a
			href={photo.pageUrl}
			title={label}
			className="absolute left-4 max-w-[calc(50%-9rem)] truncate text-[11px] text-muted-foreground opacity-60 hover:underline hover:opacity-100 focus-visible:underline focus-visible:opacity-100"
			onClick={(event) => {
				event.preventDefault();
				void openExternalLink(
					photo.pageUrl,
					tSettings("background.wallpaperLinkFailed", "Could not open source link"),
				);
			}}
		>
			{label}
		</a>
	);
}
