import { type CSSProperties, type HTMLAttributes, useId } from "react";
import { useTheme } from "@/contexts/ThemeContext";
import { GLASS_RIM_COLOR } from "./glassRim";
import { WallpaperGlassFilter } from "./WallpaperGlassFilter";
import "./WallpaperGrid.css";

export const wallpaperGridLayout = "grid grid-cols-5 gap-2";
export const wallpaperGalleryScrollerClassName =
	"custom-scrollbar -mx-1 min-h-0 min-w-0 flex-1 overflow-y-auto p-1 scroll-p-1 data-[overflow=true]:overscroll-contain";

/** One shared lens for image, video, color, gradient, and upload tiles. */
export function WallpaperGlassGrid({
	children,
	...props
}: Pick<HTMLAttributes<HTMLDivElement>, "children" | "aria-label">) {
	const { theme } = useTheme();
	const filterId = `wallpaper-glass-${useId().replace(/:/g, "")}`;
	return (
		<div
			{...props}
			className={`relative ${wallpaperGridLayout}`}
			data-wallpaper-glass-theme={theme}
			style={
				{
					"--wallpaper-glass-filter": `url(#${filterId})`,
					"--glass-rim-color": GLASS_RIM_COLOR,
				} as CSSProperties
			}
		>
			<WallpaperGlassFilter id={filterId} />
			{children}
		</div>
	);
}
