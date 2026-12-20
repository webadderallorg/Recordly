import { useLayoutEffect, useRef, useState } from "react";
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
import { springTiming } from "@/lib/uiSpring";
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

export function BackgroundSettings({ background, wallpaperAccess, accountId }: Props) {
	const [expanded, setExpanded] = useState(false);
	const viewport = useRef<HTMLDivElement>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	const startHeight = useRef<number | null>(null);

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
	function toggleGallery(animate: boolean) {
		// Sample before effect cleanup so a second press reverses from the visible height.
		startHeight.current =
			animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
				? (viewport.current?.getBoundingClientRect().height ?? null)
				: null;
		// Keep focus and layout stable while the overflow observer catches up on collapse.
		if (expanded)
			toggle.current?.animate({ display: ["inline-flex", "inline-flex"] }, springTiming);
		setExpanded((value) => !value);
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: measure after toggling and cancel when replacing the gallery.
	useLayoutEffect(() => {
		const node = viewport.current;
		const from = startHeight.current;
		startHeight.current = null;
		if (!node || from === null) return;
		const to = node.getBoundingClientRect().height;
		if (from === to) return;
		const animation = node.animate(
			[{ height: `${from}px` }, { height: `${to}px` }],
			springTiming,
		);
		return () => animation.cancel();
	}, [expanded, backgroundTab]);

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
		<div className="group/backgrounds min-w-0 w-full">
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

			<div
				ref={viewport}
				className="relative mt-3 overflow-clip [overflow-clip-margin:4px]"
				data-testid="background-slider"
			>
				{/* Only the compact view needs a fixed three-row viewport. */}
				{!expanded && (
					<div
						aria-hidden="true"
						className={`${wallpaperGridLayout} invisible pointer-events-none py-1`}
					>
						{Array.from({ length: 15 }, (_, slot) => (
							<div key={slot} className="aspect-[4/3]" />
						))}
					</div>
				)}
				<div
					className={
						expanded
							? "flex min-w-0 flex-col"
							: "absolute inset-0 flex min-h-0 min-w-0 flex-col"
					}
				>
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
							<div data-background-panel={backgroundTab} className="min-w-0">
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

			<Button
				ref={toggle}
				variant="ghost"
				size="sm"
				aria-expanded={expanded}
				data-retain-space=""
				className="mt-1 h-7 w-full text-xs text-foreground/75 aria-[expanded=false]:group-not-has-[[data-background-scroller][data-overflow=true]]/backgrounds:hidden"
				onPress={(event) =>
					toggleGallery(
						event.pointerType === "mouse" ||
							event.pointerType === "touch" ||
							event.pointerType === "pen",
					)
				}
			>
				{expanded
					? tSettings("background.showFewer", "Show fewer backgrounds")
					: tSettings("background.showMore", "Show more backgrounds")}
			</Button>
			{selectedCommons && <CommonsWallpaperCredit wallpaper={selectedCommons} />}
		</div>
	);
}
