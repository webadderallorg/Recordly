import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import {
	DEFAULT_EDITOR_PREFERENCES,
	EDITOR_PREFERENCES_STORAGE_KEY,
	type EditorPreferences,
	loadEditorPreferences,
	saveEditorPreferences,
} from "@/components/video-editor/editorPreferences";
import { useWallpaperPreviews } from "@/components/video-editor/useWallpaperPreviews";
import {
	findUnsplashWallpaperCopy,
	getRenderableAssetUrl,
	peekWallpaperThumbnailUrl,
} from "@/lib/assetPath";
import { commonsWallpaperKey } from "@/lib/commonsWallpapers";
import { DESKTOP_WALLPAPER } from "@/lib/desktopWallpaper";
import { withMediaDeadline } from "@/lib/exporter/mediaDeadline";
import { type UnsplashWallpaper, unsplashWallpaperKey } from "@/lib/unsplashWallpapers";
import { cn } from "@/lib/utils";
import {
	getWallpaperFeedTopics,
	loadWallpaperInterests,
	rememberWallpaperInterest,
	type WallpaperInterestSignal,
} from "@/lib/wallpaperInterests";
import {
	BUILT_IN_WALLPAPERS,
	DEFAULT_WALLPAPER_PATH,
	isVideoWallpaperSource,
} from "@/lib/wallpapers";
import { prepareWallpaperImage, wallpaperUploadKind } from "@/lib/wallpaperUpload";

import {
	type BackgroundTab,
	GRADIENTS,
	getBackgroundTabForWallpaper,
	isHexWallpaper,
	type WallpaperTile,
} from "./backgroundPresets";
import type { ResolvedSettingsPanelProps } from "./settingsPanelDefaults";
import { useSettingsTranslations } from "./useSettingsTranslations";

export const backgroundSettingsKeys = [
	"selected",
	"onWallpaperChange",
	"onBackgroundBlurChange",
] as const;

type WallpaperLibrary = Pick<
	EditorPreferences,
	"downloadedCommonsWallpapers" | "unsplashWallpapers" | "favoriteWallpaperKeys"
>;

function readWallpaperLibrary(preferences: EditorPreferences): WallpaperLibrary {
	const { downloadedCommonsWallpapers, favoriteWallpaperKeys, unsplashWallpapers } = preferences;
	return { downloadedCommonsWallpapers, favoriteWallpaperKeys, unsplashWallpapers };
}

// The generic "wallpaper" feed query and the photo's own caption say nothing about taste.
// Older builds saved the caption as searchTerm, so treat that as missing too.
function unsplashInterest(photo: UnsplashWallpaper, searchTerm?: string): string | null {
	const isTopic = (term?: string): term is string =>
		Boolean(term?.trim()) && term?.toLowerCase() !== "wallpaper" && term !== photo.title;
	if (isTopic(searchTerm)) return searchTerm;
	return isTopic(photo.searchTerm) ? photo.searchTerm : null;
}

// Only Unsplash activity says anything useful about what to search Unsplash for;
// built-in, uploaded and color wallpapers would surface their local labels as searches.
function wallpaperInterest(tile: WallpaperTile): string | null {
	return tile.unsplash ? unsplashInterest(tile.unsplash) : null;
}

export function useBackgroundSettings(
	props: Pick<ResolvedSettingsPanelProps, (typeof backgroundSettingsKeys)[number]>,
	initialEditorPreferences: ReturnType<typeof loadEditorPreferences>,
	enabled: boolean,
) {
	const { selected, onWallpaperChange, onBackgroundBlurChange } = props;
	const { te, tSettings } = useSettingsTranslations();
	const { wallpapers: builtInWallpapers, previews: wallpaperPreviewPaths } =
		useWallpaperPreviews(enabled);
	const [customImages, setCustomImages] = useState<string[]>(
		initialEditorPreferences.customWallpapers,
	);
	const [library, setLibrary] = useState(() => readWallpaperLibrary(initialEditorPreferences));
	const [wallpaperInterests, setWallpaperInterests] = useState(loadWallpaperInterests);
	const {
		downloadedCommonsWallpapers: downloadedCommons,
		favoriteWallpaperKeys: favoriteKeys,
		unsplashWallpapers,
	} = library;
	const selectionVersion = useRef(0);
	const pendingFavorites = useRef(new Set<string>());
	const latestSelection = useRef(selected);
	const [customImageKeys, setCustomImageKeys] = useState(() => new Map<string, string>());
	const fileInputRef = useRef<HTMLInputElement>(null);
	const builtInWallpaperPaths = useMemo(
		() => builtInWallpapers.map((wallpaper) => wallpaper.publicPath),
		[builtInWallpapers],
	);
	const [backgroundTab, setBackgroundTab] = useState<BackgroundTab>(() =>
		getBackgroundTabForWallpaper(selected),
	);
	useEffect(() => {
		latestSelection.current = selected;
		const next = getBackgroundTabForWallpaper(selected);
		setBackgroundTab((current) =>
			current === "saved" || (current === "web" && next === "image") ? current : next,
		);
	}, [selected]);

	useEffect(() => {
		if (selected.startsWith("data:image")) {
			setCustomImages((prev) => (prev.includes(selected) ? prev : [selected, ...prev]));
			return;
		}

		const isKnownWallpaper =
			builtInWallpaperPaths.includes(selected) ||
			Object.values(wallpaperPreviewPaths).includes(selected);

		if (!isKnownWallpaper && isVideoWallpaperSource(selected)) {
			setCustomImages((prev) => (prev.includes(selected) ? prev : [selected, ...prev]));
		}
	}, [builtInWallpaperPaths, selected, wallpaperPreviewPaths]);

	useEffect(() => {
		let active = true;
		// Persist a compact identifier for uploads that are stored as data URLs.
		void Promise.all(
			customImages
				.filter((url) => url.startsWith("data:"))
				.map(async (url) => {
					const hash = await crypto.subtle.digest(
						"SHA-256",
						new TextEncoder().encode(url),
					);
					const hex = Array.from(new Uint8Array(hash), (byte) =>
						byte.toString(16).padStart(2, "0"),
					);
					return [url, `custom/${hex.join("")}`] as const;
				}),
		)
			.then((entries) => {
				if (active) setCustomImageKeys(new Map(entries));
			})
			.catch(() => undefined);
		return () => {
			active = false;
		};
	}, [customImages]);

	const customTiles = useMemo(() => {
		const images: WallpaperTile[] = [];
		const videos: WallpaperTile[] = [];
		for (const url of customImages) {
			const isVideo = isVideoWallpaperSource(url);
			const favoriteKey = url.startsWith("data:")
				? customImageKeys.get(url)
				: `custom/${url}`;
			const item = {
				key: url,
				favoriteKey,
				value: url,
				previewUrl: url,
				label: isVideo
					? (url.split(/[\\/]/).pop() ?? "Custom video wallpaper")
					: `${tSettings("background.customWallpaper", "Custom wallpaper")} ${images.length + 1}`,
				removable: true,
			};
			(isVideo ? videos : images).push(item);
		}
		return { images, videos };
	}, [customImages, customImageKeys, tSettings]);

	const commonsTiles = downloadedCommons.map<WallpaperTile>((wallpaper) => ({
		key: commonsWallpaperKey(wallpaper.id),
		favoriteKey: commonsWallpaperKey(wallpaper.id),
		label: wallpaper.title,
		value: wallpaper.path,
		previewUrl: wallpaper.path,
		localPreview: true,
		removable: true,
	}));
	const unsplashTiles = unsplashWallpapers.map<WallpaperTile>((photo) => ({
		key: unsplashWallpaperKey(photo.id),
		favoriteKey: unsplashWallpaperKey(photo.id),
		label: photo.title,
		value: photo.imageUrl,
		previewUrl: photo.previewUrl,
		unsplash: photo,
	}));

	const imageWallpaperTiles = useMemo<WallpaperTile[]>(() => {
		const images = builtInWallpapers
			.filter((wallpaper) => !isVideoWallpaperSource(wallpaper.publicPath))
			.map((wallpaper) => ({
				key: `builtin/${wallpaper.id}`,
				favoriteKey: `builtin/${wallpaper.id}`,
				label: wallpaper.label,
				value: wallpaper.publicPath,
				previewUrl:
					wallpaperPreviewPaths[wallpaper.publicPath] ??
					peekWallpaperThumbnailUrl(wallpaper.publicPath) ??
					"",
			}));
		const desktopKey = `builtin/${DESKTOP_WALLPAPER}`;
		const desktop = images.find((wallpaper) => wallpaper.key === desktopKey);
		return [
			{
				...(desktop ?? {
					key: desktopKey,
					label: te("desktopWallpaper", "Desktop wallpaper"),
					value: DESKTOP_WALLPAPER,
					previewUrl: "",
					disabled: true,
				}),
				badge: te("desktop", "Desktop"),
			},
			...images.filter((wallpaper) => wallpaper.key !== desktopKey),
		];
	}, [builtInWallpapers, wallpaperPreviewPaths, te]);

	const videoWallpaperTiles = useMemo<WallpaperTile[]>(() => {
		const builtInTiles = builtInWallpapers
			.filter((wallpaper) => isVideoWallpaperSource(wallpaper.publicPath))
			.map((wallpaper) => ({
				key: `builtin/${wallpaper.id}`,
				favoriteKey: `builtin/${wallpaper.id}`,
				label: wallpaper.label,
				value: wallpaper.publicPath,
				previewUrl: wallpaper.publicPath,
			}));

		return builtInTiles;
	}, [builtInWallpapers]);

	useEffect(() => {
		saveEditorPreferences({ customWallpapers: customImages });
	}, [customImages]);

	useEffect(() => {
		const refresh = () => setLibrary(readWallpaperLibrary(loadEditorPreferences()));
		const onStorage = (event: StorageEvent) => {
			if (event.key === EDITOR_PREFERENCES_STORAGE_KEY) refresh();
		};
		window.addEventListener("focus", refresh);
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener("focus", refresh);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	const updateLibrary = (update: (current: WallpaperLibrary) => WallpaperLibrary) => {
		const next = update(readWallpaperLibrary(loadEditorPreferences()));
		saveEditorPreferences(next);
		setLibrary(next);
	};
	const isFavorite = (key: string) => favoriteKeys.includes(key);
	const learnWallpaperInterest = (term: string, signal: WallpaperInterestSignal) => {
		const next = rememberWallpaperInterest(term, signal);
		if (next) setWallpaperInterests(next);
	};
	const toggleFavorite = (key: string) => {
		const tile = tilesByFavorite.get(key);
		const term = tile ? wallpaperInterest(tile) : null;
		if (term && !isFavorite(key)) learnWallpaperInterest(term, "favorite");
		updateLibrary((current) => ({
			...current,
			favoriteWallpaperKeys: current.favoriteWallpaperKeys.includes(key)
				? current.favoriteWallpaperKeys.filter((item) => item !== key)
				: [key, ...current.favoriteWallpaperKeys],
		}));
	};
	const rememberUnsplashWallpaper = (
		photo: UnsplashWallpaper,
		favorite: boolean,
		searchTerm?: string,
	) => {
		const key = unsplashWallpaperKey(photo.id);
		const term = unsplashInterest(photo, searchTerm);
		const savedPhoto = { ...photo, searchTerm: term ?? undefined };
		if (favorite && term) learnWallpaperInterest(term, "favorite");
		updateLibrary((current) => ({
			...current,
			unsplashWallpapers: current.unsplashWallpapers.some((item) => item.id === photo.id)
				? current.unsplashWallpapers.map((item) =>
						item.id === photo.id ? savedPhoto : item,
					)
				: [...current.unsplashWallpapers, savedPhoto],
			favoriteWallpaperKeys:
				favorite && !current.favoriteWallpaperKeys.includes(key)
					? [key, ...current.favoriteWallpaperKeys]
					: current.favoriteWallpaperKeys,
		}));
	};
	const toggleUnsplashFavorite = async (photo: UnsplashWallpaper, searchTerm?: string) => {
		const key = unsplashWallpaperKey(photo.id);
		if (isFavorite(key)) {
			toggleFavorite(key);
			return;
		}
		if (pendingFavorites.current.has(key)) return;
		pendingFavorites.current.add(key);
		try {
			const saved = await window.electronAPI.saveUnsplashWallpaperCopy(
				photo.imageUrl,
				photo.downloadLocation,
			);
			if (!saved) throw new Error("Unsplash offline save failed");
			rememberUnsplashWallpaper(photo, true, searchTerm);
		} catch {
			toast.error(
				tSettings(
					"background.wallpaperOfflineSaveFailed",
					"Could not save this wallpaper for offline use.",
				),
			);
		} finally {
			pendingFavorites.current.delete(key);
		}
	};
	const commitWallpaper = (value: string) => {
		selectionVersion.current += 1;
		latestSelection.current = value;
		onWallpaperChange(value);
	};
	const applyUnsplashWallpaper = async (photo: UnsplashWallpaper, searchTerm?: string) => {
		const version = ++selectionVersion.current;
		const previous = latestSelection.current;
		if (previous === photo.imageUrl) return;
		const isCurrent = () =>
			version === selectionVersion.current && latestSelection.current === previous;
		const image = new Image();
		try {
			let source = await getRenderableAssetUrl(photo.imageUrl);
			if (!isCurrent()) return;
			if (source === photo.imageUrl) {
				const tracked = await window.electronAPI
					.trackUnsplashWallpaper(photo.downloadLocation)
					.catch(() => false);
				if (!tracked) {
					const localCopy = await findUnsplashWallpaperCopy(photo.imageUrl);
					if (!localCopy) throw new Error("Unsplash download event failed");
					source = await getRenderableAssetUrl(localCopy);
				}
			}
			if (!isCurrent()) return;
			image.src = source;
			await withMediaDeadline(() => image.decode(), {
				timeoutMs: 12000,
				message: "Timed out loading wallpaper",
			});
			if (!isCurrent()) return;
			rememberUnsplashWallpaper(photo, false, searchTerm);
			const term = unsplashInterest(photo, searchTerm);
			if (term) learnWallpaperInterest(term, "apply");
			commitWallpaper(photo.imageUrl);
		} catch {
			image.removeAttribute("src");
			if (!isCurrent()) return;
			toast.error(
				tSettings("background.wallpaperApplyFailed", "Could not apply this wallpaper"),
			);
		}
	};
	const selectWallpaper = (value: string) => {
		const photo = unsplashWallpapers.find((item) => item.imageUrl === value);
		if (photo) void applyUnsplashWallpaper(photo);
		else commitWallpaper(value);
	};
	const getWallpaperTileState = (candidateValue: string, previewPath?: string) => {
		if (!selected) return false;
		if (selected === candidateValue || (previewPath && selected === previewPath)) return true;
		try {
			const clean = (s: string) => s.replace(/^file:\/\//, "").replace(/^\//, "");
			if (clean(selected).endsWith(clean(candidateValue))) return true;
			if (clean(candidateValue).endsWith(clean(selected))) return true;
			if (previewPath && clean(selected).endsWith(clean(previewPath))) return true;
			if (previewPath && clean(previewPath).endsWith(clean(selected))) return true;
		} catch {
			return false;
		}
		return false;
	};

	const wallpaperTileClass = (isSelected: boolean) =>
		cn(
			"group relative aspect-[4/3] h-auto w-full min-w-0 overflow-hidden rounded-md p-1",
			isSelected && "opacity-70",
		);
	const resetBackgroundSection = () => {
		onBackgroundBlurChange?.(DEFAULT_EDITOR_PREFERENCES.backgroundBlur);

		const preferredWallpaper = DEFAULT_EDITOR_PREFERENCES.wallpaper;
		const hasPreferredWallpaper =
			(preferredWallpaper && builtInWallpaperPaths.includes(preferredWallpaper)) ||
			(preferredWallpaper && customImages.includes(preferredWallpaper)) ||
			(preferredWallpaper && isHexWallpaper(preferredWallpaper)) ||
			(preferredWallpaper && GRADIENTS.includes(preferredWallpaper));

		commitWallpaper(
			(hasPreferredWallpaper ? preferredWallpaper : "") ||
				builtInWallpaperPaths[0] ||
				BUILT_IN_WALLPAPERS[0]?.publicPath ||
				"",
		);
	};
	const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		try {
			const kind = wallpaperUploadKind(file);
			if (!kind) throw new Error("Unsupported wallpaper");
			if (kind === "video") {
				const result = await window.electronAPI.importWallpaperVideo(file);
				if (!result.success || !result.path) throw new Error("Unreadable video");
				const filePath = result.path;
				setCustomImages((prev) => (prev.includes(filePath) ? prev : [filePath, ...prev]));
				commitWallpaper(filePath);
				toast.success(te("videoBackgroundAdded", "Video background added"));
				return;
			}
			const dataUrl = await prepareWallpaperImage(file);
			setCustomImages((prev) => (prev.includes(dataUrl) ? prev : [...prev, dataUrl]));
			commitWallpaper(dataUrl);
			toast.success(tSettings("background.uploadSuccess"));
		} catch {
			toast.error(tSettings("background.wallpaperImportError", "Could not add wallpaper"), {
				description: tSettings(
					"background.unsupportedWallpaper",
					"Could not open this wallpaper. Try JPEG, PNG, WebP, AVIF, GIF, SVG, BMP, HEIC/HEIF, or a supported video such as MP4 or WebM.",
				),
			});
		}
	};

	const handleVideoUpload = async () => {
		try {
			const result = await window.electronAPI.openVideoFilePicker();
			if (!result?.success || !result.path) return;
			const filePath = result.path;
			if (!isVideoWallpaperSource(filePath)) {
				toast.error(te("unsupportedFormat", "Unsupported format"), {
					description: te(
						"selectVideoFile",
						"Please select a video file (mp4, webm, mov, etc.)",
					),
				});
				return;
			}
			setCustomImages((prev) => (prev.includes(filePath) ? prev : [filePath, ...prev]));
			commitWallpaper(filePath);
			toast.success(te("videoBackgroundAdded", "Video background added"));
		} catch {
			toast.error(te("videoBackgroundImportFailed", "Failed to import video background"));
		}
	};

	const handleRemoveCustomImage = (imageUrl: string) => {
		const wallpaper = [...customTiles.images, ...customTiles.videos, ...commonsTiles].find(
			(item) => item.value === imageUrl,
		);
		// Keep legacy downloads on disk because projects can still refer to them.
		updateLibrary((current) => ({
			...current,
			downloadedCommonsWallpapers: current.downloadedCommonsWallpapers.filter(
				(item) => item.path !== imageUrl,
			),
			favoriteWallpaperKeys: current.favoriteWallpaperKeys.filter(
				(key) => key !== wallpaper?.favoriteKey,
			),
		}));
		setCustomImages((prev) => prev.filter((img) => img !== imageUrl));
		// If the removed image was selected, clear selection
		if (selected === imageUrl) {
			commitWallpaper(
				builtInWallpapers.find((wallpaper) => wallpaper.id === DESKTOP_WALLPAPER)
					?.publicPath ?? DEFAULT_WALLPAPER_PATH,
			);
		}
	};

	const images = [
		...imageWallpaperTiles.slice(0, 1),
		...customTiles.images,
		...commonsTiles,
		...imageWallpaperTiles.slice(1),
	];
	const videos = [...customTiles.videos, ...videoWallpaperTiles];
	const tilesByFavorite = new Map(
		[...images, ...videos, ...unsplashTiles]
			.filter((item) => item.favoriteKey)
			.map((item) => [item.favoriteKey, item]),
	);
	const savedTiles = favoriteKeys.flatMap((key) => {
		const item = tilesByFavorite.get(key);
		return item ? [item] : [];
	});
	const feedTopics = getWallpaperFeedTopics(
		wallpaperInterests,
		savedTiles.flatMap((tile) => wallpaperInterest(tile) ?? []),
	);

	return {
		backgroundTab,
		setBackgroundTab,
		fileInputRef,
		handleImageUpload,
		handleVideoUpload,
		handleRemoveCustomImage,
		getWallpaperTileState,
		imageWallpaperTiles: images,
		videoWallpaperTiles: videos,
		savedTiles,
		isFavorite,
		toggleFavorite,
		learnWallpaperInterest,
		feedTopics,
		toggleUnsplashFavorite,
		applyUnsplashWallpaper,
		selectWallpaper,
		selectedUnsplash: unsplashWallpapers.find((photo) => photo.imageUrl === selected),
		selectedCommons: downloadedCommons.find((wallpaper) => wallpaper.path === selected),
		selected,
		wallpaperTileClass,
		resetBackgroundSection,
	};
}
