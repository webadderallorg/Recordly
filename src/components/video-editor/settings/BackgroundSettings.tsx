import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup, ChoiceItem } from "@/components/ui/choice-group";
import { Heart } from "@/components/ui/icons";
import { ColorBackgroundPicker } from "@/components/video-editor/ColorBackgroundPicker";
import { GradientPicker } from "@/components/video-editor/GradientPicker";
import {
	wallpaperGalleryScrollerClassName,
	wallpaperGridLayout,
} from "@/components/video-editor/WallpaperGlassGrid";
import { WallpaperGrid } from "@/components/video-editor/WallpaperGrid";
import { WALLPAPER_UPLOAD_ACCEPT } from "@/lib/wallpaperUpload";
import { type BackgroundTab, colorPalette, GRADIENTS } from "./backgroundPresets";
import { CommonsWallpaperCredit } from "./CommonsWallpaperCredit";
import type { SettingsPanelProps } from "./settingsPanelProps";
import type { useBackgroundSettings } from "./useBackgroundSettings";
import { useScrollableOverflow } from "./useScrollFade";
import { useSettingsTranslations } from "./useSettingsTranslations";
import { WebWallpaperSearch } from "./WebWallpaperSearch";

type Props = {
	wallpaperAccess?: SettingsPanelProps["wallpaperAccess"];
	accountId?: string;
	background: ReturnType<typeof useBackgroundSettings>;
};

// Reserve five rows regardless of how many wallpapers the current tab contains.
const gallerySlots = 25;

export function BackgroundSettings({ background, wallpaperAccess, accountId }: Props) {
	const [gradientOpen, setGradientOpen] = useState(false);
	const { tSettings, t } = useSettingsTranslations();
	const {
		backgroundTab,
		setBackgroundTab,
		fileInputRef,
		handleImageUpload,
		handleVideoUpload,
		handleRemoveCustomImage,
		getWallpaperTileState,
		isFavorite,
		toggleFavorite,
		learnWallpaperInterest,
		feedTopics,
		toggleUnsplashFavorite,
		applyUnsplashWallpaper,
		selectWallpaper,
		selectedUnsplash,
		selectedCommons,
		imageWallpaperTiles,
		videoWallpaperTiles,
		savedTiles,
		selected,
		wallpaperTileClass,
	} = background;
	const galleryRef = useRef<HTMLDivElement>(null);
	const galleryOverflows = useScrollableOverflow(galleryRef, backgroundTab);
	const savedLabel = tSettings("background.savedWallpapers", "Saved");
	const imageTab = backgroundTab === "image";
	const savedTab = backgroundTab === "saved";
	const activeTiles = imageTab
		? imageWallpaperTiles
		: savedTab
			? savedTiles
			: videoWallpaperTiles;

	return (
		<div className="min-w-0 w-full">
			<ChoiceGroup
				type="single"
				value={backgroundTab}
				onValueChange={(value) => setBackgroundTab(value as BackgroundTab)}
				aria-label={tSettings("background.title", "Background type")}
				className="custom-scrollbar flex min-w-0 w-full flex-nowrap gap-2 overflow-x-auto overscroll-x-contain pb-1"
			>
				<ChoiceItem
					value="saved"
					aria-label={savedLabel}
					title={savedLabel}
					className="shrink-0 px-2.5"
				>
					<span title={savedLabel}>
						<Heart className="size-4" weight="fill" aria-hidden="true" />
					</span>
				</ChoiceItem>
				{(
					[
						{ value: "image", label: tSettings("background.image") },
						{ value: "video", label: tSettings("background.video", "Video") },
						{ value: "colors", label: t("capture.colors") },
						{ value: "web", label: tSettings("background.web", "Web") },
					] as const
				).map((option) => (
					<ChoiceItem
						key={option.value}
						value={option.value}
						className="shrink-0 grow whitespace-nowrap px-2.5"
					>
						{option.label}
					</ChoiceItem>
				))}
			</ChoiceGroup>

			<input
				type="file"
				ref={fileInputRef}
				onChange={handleImageUpload}
				accept={WALLPAPER_UPLOAD_ACCEPT}
				className="hidden"
			/>

			<div className="relative mt-3" data-testid="background-slider">
				<div
					aria-hidden="true"
					className={`${wallpaperGridLayout} invisible pointer-events-none py-1`}
				>
					{Array.from({ length: gallerySlots }, (_, slot) => (
						<div key={slot} className="aspect-[4/3]" />
					))}
				</div>
				<div className="absolute inset-0 flex min-h-0 min-w-0 flex-col gap-2">
					{wallpaperAccess?.token && accountId ? (
						<WebWallpaperSearch
							key={accountId}
							token={wallpaperAccess.token}
							active={backgroundTab === "web"}
							selectedId={selectedUnsplash?.id}
							isFavorite={isFavorite}
							feedTopics={feedTopics}
							onSearch={(term) => learnWallpaperInterest(term, "search")}
							onSelect={(photo, term) => void applyUnsplashWallpaper(photo, term)}
							onFavorite={(photo, term) => void toggleUnsplashFavorite(photo, term)}
						/>
					) : (
						backgroundTab === "web" && (
							<div
								data-background-panel="web"
								className="flex flex-1 flex-col items-center justify-center gap-2 px-2 text-center"
							>
								<Button
									size="sm"
									variant="secondary"
									className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-balance"
									onPress={wallpaperAccess?.onSignIn}
								>
									{tSettings(
										"background.wallpaperSignIn",
										"Sign in to search for backgrounds",
									)}
								</Button>
								<p className="max-w-60 text-balance text-xs leading-4 text-muted-foreground">
									{tSettings(
										"background.wallpaperBetaNotice",
										"This feature is in beta; uninterrupted access not guaranteed.",
									)}
								</p>
							</div>
						)
					)}
					{backgroundTab !== "web" && (
						<div
							key={backgroundTab}
							ref={galleryRef}
							data-background-scroller={backgroundTab}
							data-overflow={galleryOverflows || undefined}
							className={wallpaperGalleryScrollerClassName}
						>
							<div
								data-background-panel={backgroundTab}
								className="motion-enter min-w-0"
							>
								{backgroundTab === "colors" ? (
									<ColorBackgroundPicker
										value={selected}
										presets={colorPalette}
										tileClassName={wallpaperTileClass}
										onChange={selectWallpaper}
										onCreateGradient={() => setGradientOpen(true)}
									>
										<GradientPicker
											value={selected}
											presets={GRADIENTS}
											tileClassName={wallpaperTileClass}
											onChange={selectWallpaper}
											embedded
											open={gradientOpen}
											onOpenChange={setGradientOpen}
										/>
									</ColorBackgroundPicker>
								) : savedTab && savedTiles.length === 0 ? (
									<p className="py-2 text-xs text-muted-foreground">
										{tSettings(
											"background.savedWallpapersEmpty",
											"Favorite a wallpaper to find it here.",
										)}
									</p>
								) : (
									<WallpaperGrid
										addLabel={
											imageTab
												? tSettings(
														"background.addWallpaper",
														"Add wallpaper",
													)
												: tSettings(
														"background.addVideoWallpaper",
														"Add video wallpaper",
													)
										}
										onAdd={
											savedTab
												? undefined
												: imageTab
													? () => fileInputRef.current?.click()
													: handleVideoUpload
										}
										onSelect={selectWallpaper}
										onRemove={savedTab ? undefined : handleRemoveCustomImage}
										isSelected={getWallpaperTileState}
										isFavorite={isFavorite}
										onFavorite={toggleFavorite}
										items={activeTiles}
									/>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
			{selectedCommons && <CommonsWallpaperCredit wallpaper={selectedCommons} />}
		</div>
	);
}
