import { Input, Skeleton } from "@heroui/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MagnifyingGlass } from "@/components/ui/icons";
import {
	WallpaperGlassGrid,
	wallpaperGalleryScrollerClassName,
} from "@/components/video-editor/WallpaperGlassGrid";
import { WallpaperGrid } from "@/components/video-editor/WallpaperGrid";
import {
	loadWallpaperFeed,
	type WallpaperFeed,
	type WallpaperFeedItem,
	wallpaperFeedSize,
} from "@/lib/unsplashWallpaperFeed";
import { type UnsplashWallpaper, unsplashWallpaperKey } from "@/lib/unsplashWallpapers";
import { getWallpaperSearchSuggestions, type WallpaperFeedTopic } from "@/lib/wallpaperInterests";
import { useHorizontalScrollFade, useScrollableOverflow } from "./useScrollFade";
import { useSettingsTranslations } from "./useSettingsTranslations";

export function WebWallpaperSearch({
	token,
	active,
	selectedId,
	isFavorite,
	feedTopics,
	onSearch,
	onFavorite,
	onSelect,
}: {
	token: string;
	active: boolean;
	selectedId?: string;
	isFavorite: (key: string) => boolean;
	feedTopics: readonly WallpaperFeedTopic[];
	onSearch: (term: string) => void;
	onFavorite: (photo: UnsplashWallpaper, term?: string) => void;
	onSelect: (photo: UnsplashWallpaper, term?: string) => void;
}) {
	const { tSettings } = useSettingsTranslations();
	const [query, setQuery] = useState("");
	const [home, setHome] = useState<
		WallpaperFeed & {
			suggestions: string[];
		}
	>();
	const [results, setResults] = useState<WallpaperFeedItem[]>([]);
	const [status, setStatus] = useState<
		"idle" | "searching" | "ok" | "unconfigured" | "rateLimited" | "throttled" | "error"
	>("idle");
	const searchInputRef = useRef<HTMLInputElement>(null);
	const galleryRef = useRef<HTMLDivElement>(null);
	const suggestionsRef = useRef<HTMLDivElement>(null);
	const visibleWallpapers = status === "idle" ? home?.items : results;
	const suggestions = home?.suggestions ?? getWallpaperSearchSuggestions(feedTopics);
	const showSuggestions = active && !query.trim() && status !== "searching";
	const suggestionFade = useHorizontalScrollFade(
		suggestionsRef,
		showSuggestions ? suggestions.join("\u0000") : null,
	);
	const galleryOverflows = useScrollableOverflow(galleryRef, active ? visibleWallpapers : null);
	const searchGeneration = useRef(0);
	const loadHome = useEffectEvent(async () => {
		const suggestions = getWallpaperSearchSuggestions(feedTopics);
		try {
			const feed = await loadWallpaperFeed(
				token,
				feedTopics,
				(photo) => photo.id === selectedId || isFavorite(unsplashWallpaperKey(photo.id)),
			);
			return { ...feed, suggestions };
		} catch {
			return { items: [], failure: "error" as const, suggestions };
		}
	});

	useEffect(() => {
		if (!active || status !== "idle") return;
		let mounted = true;
		void loadHome().then((next) => {
			if (mounted) setHome(next);
		});
		return () => {
			mounted = false;
		};
	}, [active, status]);

	useEffect(
		() => () => {
			searchGeneration.current += 1;
		},
		[],
	);

	async function search(term: string) {
		if (!term || status === "searching") return;
		const generation = ++searchGeneration.current;
		galleryRef.current?.scrollTo({ top: 0 });
		setStatus("searching");
		setResults([]);
		try {
			const result = await window.electronAPI.searchUnsplashWallpapers(term, token);
			if (searchGeneration.current !== generation) return;
			setStatus(result.status);
			if (result.status === "ok") {
				setResults(result.photos.map((photo) => ({ photo, term })));
				// Only searches Unsplash answered count; typos and offline attempts don't.
				if (result.photos.length > 0) onSearch(term);
			}
		} catch {
			if (searchGeneration.current === generation) setStatus("error");
		}
	}

	if (!active) return null;
	const searchLabel = tSettings("background.wallpaperSearchQuery", "Search Unsplash");

	return (
		<div
			data-background-panel="web"
			className="motion-enter flex min-h-0 min-w-0 flex-1 flex-col gap-2"
		>
			<form
				className="relative min-w-0 shrink-0"
				onSubmit={(event) => {
					event.preventDefault();
					void search(query.trim());
				}}
			>
				<Input
					ref={searchInputRef}
					className="w-full pr-11 [&::-webkit-search-cancel-button]:hidden"
					type="search"
					aria-label={searchLabel}
					placeholder={searchLabel}
					value={query}
					onChange={(event) => {
						const value = event.target.value;
						setQuery(value);
						if (!value.trim() && status !== "idle") {
							searchGeneration.current += 1;
							setHome(undefined);
							setStatus("idle");
						}
					}}
					maxLength={150}
				/>
				<Button
					type="submit"
					size="sm"
					variant="ghost"
					isIconOnly
					aria-label={tSettings("background.wallpaperSearchAction", "Search")}
					isDisabled={!query.trim() || status === "searching"}
					className="absolute inset-y-0 right-1 my-auto size-8 min-w-0"
				>
					<MagnifyingGlass aria-hidden="true" />
				</Button>
			</form>
			{showSuggestions && (
				<div className="relative min-w-0 shrink-0">
					<div
						ref={suggestionsRef}
						role="group"
						aria-label={tSettings(
							"background.wallpaperSuggestions",
							"Suggested searches",
						)}
						data-fade-start={suggestionFade.start || undefined}
						data-fade-end={suggestionFade.end || undefined}
						className="wallpaper-search-suggestions custom-scrollbar flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain p-0.5"
					>
						{suggestions.map((term) => (
							<Button
								key={term}
								type="button"
								size="sm"
								variant="secondary"
								className="h-7 min-w-0 max-w-full shrink-0 rounded-full px-2.5 text-xs"
								onPress={() => {
									searchInputRef.current?.focus();
									setQuery(term);
									void search(term);
								}}
							>
								<span className="truncate">{term}</span>
							</Button>
						))}
					</div>
					{suggestionFade.start && (
						<span
							aria-hidden="true"
							data-suggestion-fade="start"
							className="pointer-events-none absolute top-0 start-0 h-8 w-4 backdrop-blur-[1px] [mask-image:linear-gradient(to_right,black,transparent)] rtl:[mask-image:linear-gradient(to_left,black,transparent)]"
						/>
					)}
					{suggestionFade.end && (
						<span
							aria-hidden="true"
							data-suggestion-fade="end"
							className="pointer-events-none absolute top-0 end-0 h-8 w-4 backdrop-blur-[1px] [mask-image:linear-gradient(to_left,black,transparent)] rtl:[mask-image:linear-gradient(to_right,black,transparent)]"
						/>
					)}
				</div>
			)}
			<p role="status" className="shrink-0 text-xs text-muted-foreground empty:hidden">
				{status === "searching" &&
					tSettings("background.wallpaperSearching", "Searching Unsplash…")}
				{(status === "unconfigured" ||
					(status === "idle" && home?.failure === "unconfigured")) &&
					tSettings(
						"background.wallpaperSearchUnconfigured",
						"Unsplash is not configured in this build.",
					)}
				{(status === "rateLimited" ||
					(status === "idle" && home?.failure === "rateLimited")) &&
					tSettings(
						"background.wallpaperSearchRateLimited",
						"Due to popular demand, we've hit the rate limit for this service. We're working on an agreement with Unsplash to get this fixed. This will be a temporary issue!",
					)}
				{(status === "throttled" || (status === "idle" && home?.failure === "throttled")) &&
					tSettings(
						"background.wallpaperSearchThrottled",
						"You're searching quickly. Wait a minute, then try again.",
					)}
				{(status === "error" || (status === "idle" && home?.failure === "error")) &&
					tSettings(
						"background.wallpaperSearchFailed",
						"Wallpaper search is temporarily unavailable. Try again.",
					)}
				{status === "ok" &&
					results.length === 0 &&
					tSettings(
						"background.wallpaperSearchEmpty",
						"No matching wallpapers. Try a different search.",
					)}
			</p>
			<div
				ref={galleryRef}
				data-background-scroller="web"
				data-overflow={galleryOverflows || undefined}
				aria-busy={visibleWallpapers === undefined || undefined}
				className={wallpaperGalleryScrollerClassName}
			>
				{visibleWallpapers === undefined ? (
					<div aria-hidden="true">
						<WallpaperGlassGrid>
							{Array.from({ length: wallpaperFeedSize }, (_, index) => (
								<Skeleton key={index} className="aspect-[4/3] rounded-md" />
							))}
						</WallpaperGlassGrid>
					</div>
				) : (
					visibleWallpapers.length > 0 && (
						<WallpaperGrid
							ariaLabel={tSettings(
								"background.wallpaperResults",
								"Wallpaper results",
							)}
							items={visibleWallpapers.map(({ photo }) => ({
								key: photo.id,
								value: photo.id,
								favoriteKey: unsplashWallpaperKey(photo.id),
								previewUrl: photo.previewUrl,
								label: photo.title,
								unsplash: photo,
							}))}
							onSelect={(id) => {
								const result = visibleWallpapers.find(
									({ photo }) => photo.id === id,
								);
								if (result) onSelect(result.photo, result.term);
							}}
							isSelected={(id) => id === selectedId}
							isFavorite={isFavorite}
							onFavorite={(_, id) => {
								const result = visibleWallpapers.find(
									({ photo }) => photo.id === id,
								);
								if (result) onFavorite(result.photo, result.term);
							}}
						/>
					)
				)}
			</div>
		</div>
	);
}
