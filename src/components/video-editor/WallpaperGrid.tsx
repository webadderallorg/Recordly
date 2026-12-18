import { Button, ToggleButton, Tooltip } from "@heroui/react";
import { useEffect, useState } from "react";
import { DesktopIcon, Heart, Plus, X } from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import {
	findUnsplashWallpaperCopy,
	getRenderableVideoUrl,
	getWallpaperThumbnailUrl,
	peekWallpaperThumbnailUrl,
} from "@/lib/assetPath";
import { isVideoWallpaperSource } from "@/lib/wallpapers";
import type { WallpaperTile } from "./settings/backgroundPresets";
import { WallpaperGlassGrid } from "./WallpaperGlassGrid";

const tileActionClass =
	"wallpaper-tile-action absolute top-0.5 z-10 size-5 min-w-0 rounded-full p-0 bg-overlay text-foreground shadow-sm motion-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

export function WallpaperGrid({
	items,
	addLabel,
	onAdd,
	onSelect,
	onRemove,
	isSelected,
	ariaLabel,
	isFavorite,
	onFavorite,
}: {
	items: WallpaperTile[];
	addLabel?: string;
	onAdd?: () => void;
	onSelect: (value: string) => void;
	onRemove?: (value: string) => void;
	isSelected: (value: string, previewUrl?: string) => boolean;
	ariaLabel?: string;
	isFavorite?: (key: string) => boolean;
	onFavorite?: (key: string, value: string) => void;
}) {
	const te = useScopedT("editing");
	const tSettings = useScopedT("settings");
	return (
		<WallpaperGlassGrid aria-label={ariaLabel}>
			{onAdd && (
				<Button
					variant="secondary"
					isIconOnly
					aria-label={addLabel}
					onPress={onAdd}
					className="wallpaper-upload-tile aspect-[4/3] h-auto w-full min-w-0 overflow-hidden rounded-md p-0 text-muted"
				>
					<Plus className="relative z-10 size-4" />
				</Button>
			)}
			{items.map((item) => {
				const selected = !item.disabled && isSelected(item.value, item.previewUrl);
				const favoriteKey = item.favoriteKey;
				const favorite = Boolean(favoriteKey && isFavorite?.(favoriteKey));
				const tile = (
					<ToggleButton
						isSelected={selected}
						isDisabled={item.disabled}
						aria-label={item.label}
						onChange={() => onSelect(item.value)}
						className="wallpaper-tile relative aspect-[4/3] h-auto w-full min-w-0 overflow-hidden rounded-md p-0"
					>
						{item.localPreview ? (
							<LocalWallpaperPreview key={item.previewUrl} path={item.previewUrl} />
						) : isVideoWallpaperSource(item.previewUrl) ? (
							<WallpaperVideoPreview src={item.previewUrl} />
						) : (
							<WallpaperImagePreview
								key={
									favorite && item.unsplash
										? `offline:${item.previewUrl}`
										: item.previewUrl
								}
								src={item.previewUrl}
								original={item.value}
								desktop={Boolean(item.badge)}
								offlineImageUrl={favorite ? item.unsplash?.imageUrl : undefined}
							/>
						)}
					</ToggleButton>
				);
				return (
					<div key={item.key} className="group relative flex min-w-0">
						{item.unsplash ? (
							<Tooltip delay={600} closeDelay={100} shouldSkipAnimation>
								{tile}
								<Tooltip.Content
									className="pointer-events-none max-w-64 text-xs"
									offset={6}
								>
									{tSettings(
										"background.unsplashPhotoCredit",
										"Photo by {{photographer}} on {{source}}",
										{ photographer: item.unsplash.artist, source: "Unsplash" },
									)}
								</Tooltip.Content>
							</Tooltip>
						) : (
							tile
						)}
						{favoriteKey && onFavorite && (
							<ToggleButton
								variant="default"
								isIconOnly
								aria-label={tSettings(
									"background.favoriteWallpaper",
									"Favorite {{name}}",
									{
										name: item.label,
									},
								)}
								isSelected={favorite}
								isDisabled={item.disabled}
								onChange={() => onFavorite(favoriteKey, item.value)}
								className={`${tileActionClass} left-0.5 ${favorite ? "opacity-100" : "opacity-0"}`}
							>
								<Heart
									className="size-3"
									weight={favorite ? "fill" : "regular"}
									aria-hidden="true"
								/>
							</ToggleButton>
						)}
						{item.removable && onRemove && (
							<Button
								variant="secondary"
								isIconOnly
								aria-label={te("removeGradient", "Remove {{name}}", {
									name: item.label,
								})}
								onPress={() => onRemove(item.value)}
								className={`${tileActionClass} right-0.5 opacity-0`}
							>
								<X className="size-3" />
							</Button>
						)}
					</div>
				);
			})}
		</WallpaperGlassGrid>
	);
}

function LocalWallpaperPreview({ path }: { path: string }) {
	const [src, setSrc] = useState(() => peekWallpaperThumbnailUrl(path) ?? "");
	useEffect(() => {
		let active = true;
		void getWallpaperThumbnailUrl(path)
			.then((url) => {
				if (active) setSrc(url);
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [path]);
	return <WallpaperImagePreview key={src} src={src} desktop={false} />;
}

function WallpaperImagePreview({
	src,
	desktop,
	offlineImageUrl,
	original,
}: {
	src: string;
	desktop: boolean;
	offlineImageUrl?: string;
	original?: string;
}) {
	const [failed, setFailed] = useState(false);
	const [offlinePreview, setOfflinePreview] = useState<string>();

	const bundled = src.startsWith("/wallpaper-thumbnails/");
	if (!src || failed) {
		return desktop ? <DesktopIcon className="size-4 text-muted" aria-hidden="true" /> : null;
	}

	return (
		<img
			src={offlinePreview ?? (bundled && location.protocol === "file:" ? "." + src : src)}
			alt=""
			loading="lazy"
			decoding="async"
			draggable={false}
			onError={() => {
				setFailed(true);
				if (offlinePreview) return;
				if (bundled && original?.startsWith("/wallpapers/")) {
					void getWallpaperThumbnailUrl(original)
						.then((url) => {
							if (url) {
								setOfflinePreview(url);
								setFailed(false);
							}
						})
						.catch(() => undefined);
					return;
				}
				if (!offlineImageUrl) return;
				void findUnsplashWallpaperCopy(offlineImageUrl)
					.then((file) => (file ? getWallpaperThumbnailUrl(file) : undefined))
					.then((preview) => {
						if (!preview) return;
						setOfflinePreview(preview);
						setFailed(false);
					})
					.catch(() => undefined);
			}}
			className="absolute inset-0 h-full w-full select-none object-cover"
		/>
	);
}

function WallpaperVideoPreview({ src }: { src: string }) {
	const [resolvedSrc, setResolvedSrc] = useState(src);

	useEffect(() => {
		let cancelled = false;
		setResolvedSrc(src);

		void (async () => {
			try {
				const nextSrc = await getRenderableVideoUrl(src);
				if (!cancelled) {
					setResolvedSrc(nextSrc);
				}
			} catch {
				if (!cancelled) {
					setResolvedSrc(src);
				}
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [src]);

	return (
		<video
			src={resolvedSrc}
			muted
			playsInline
			preload="metadata"
			className="absolute inset-0 h-full w-full select-none object-cover"
			draggable={false}
			onMouseEnter={(e) => e.currentTarget.play().catch(() => undefined)}
			onMouseLeave={(e) => {
				e.currentTarget.pause();
				e.currentTarget.currentTime = 0;
			}}
		/>
	);
}
