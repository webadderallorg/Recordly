import { loadAppSetting, saveAppSetting } from "./appSettings";
import { BUILT_IN_WALLPAPERS } from "./wallpapers";

const interestsKey = "recordly.wallpaper-interests.v3";
const legacyInterestsKeys = [
	"recordly.wallpaper-interests.v2",
	"recordly.wallpaper-interests.v1",
] as const;
const historyLimit = 36;
const queryLimit = 150;
const defaultSearchSuggestions = ["Mountains", "Abstract", "Pastel"];
const weights = { search: 1, apply: 3, favorite: 4 } as const;

// v1/v2 also recorded picks of local wallpapers (built-ins, uploads, colors, gradients).
// Those labels are not Unsplash topics, so they are dropped once when migrating; v3 only
// ever holds Unsplash activity, so a real search for e.g. "Ventura" is kept.
const localWallpaperTerms = new Set(
	[
		...BUILT_IN_WALLPAPERS.map((wallpaper) => wallpaper.label),
		"Custom wallpaper",
		"Video wallpaper",
		"Solid colors",
		"Gradient",
	].map((term) => term.toLowerCase()),
);

export type WallpaperInterestSignal = keyof typeof weights;
export type WallpaperFeedTopic = { term: string; slots: number };

function readHistory(key: string): unknown {
	const saved = loadAppSetting<unknown>(key);
	if (saved !== null) return saved;
	try {
		return JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
	} catch {
		return null;
	}
}

function normalizeTerm(term: string): string {
	return term.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, queryLimit).trimEnd();
}

function toTerms(stored: unknown, legacy: boolean): string[] {
	if (!Array.isArray(stored)) return [];
	return stored
		.filter((term): term is string => typeof term === "string")
		.map((term) => normalizeTerm(legacy ? term.replace(/^(search|apply|favorite):/, "") : term))
		.filter((term) => term && !(legacy && localWallpaperTerms.has(term.toLowerCase())))
		.slice(-historyLimit);
}

export function loadWallpaperInterests(): string[] {
	const current = readHistory(interestsKey);
	if (current !== null) return toTerms(current, false);
	for (const key of legacyInterestsKeys) {
		const legacy = readHistory(key);
		if (legacy !== null) return toTerms(legacy, true);
	}
	return [];
}

export function rememberWallpaperInterest(text: string, signal: WallpaperInterestSignal) {
	const term = normalizeTerm(text);
	if (!term) return;
	const next = [...loadWallpaperInterests(), ...Array<string>(weights[signal]).fill(term)].slice(
		-historyLimit,
	);
	saveAppSetting(interestsKey, next);
	try {
		globalThis.localStorage?.setItem(interestsKey, JSON.stringify(next));
	} catch {
		// Desktop settings also store the history.
	}
	return next;
}

export function getWallpaperFeedTopics(
	history: readonly string[],
	savedTitles: readonly string[],
): WallpaperFeedTopic[] {
	const ranking = new Map<string, { term: string; score: number }>();
	const add = (term: string, weight: number) => {
		const cleaned = normalizeTerm(term);
		if (!cleaned) return;
		const key = cleaned.toLowerCase();
		const entry = ranking.get(key);
		if (entry) entry.score += weight;
		else ranking.set(key, { term: cleaned, score: weight });
	};

	// Preserve the most recent wording and use recency to break ties.
	for (const term of [...history].reverse()) add(term, 1);
	for (const title of savedTitles.slice(0, 5)) add(title, weights.favorite);

	return [...ranking.values()]
		.sort((first, second) => second.score - first.score)
		.slice(0, 2)
		.map(({ term, score }, index) => ({ term, slots: Math.min(5 - index, score + 1) }));
}

export function getWallpaperSearchSuggestions(feedTopics: readonly WallpaperFeedTopic[]): string[] {
	const [primary, secondary] = feedTopics;
	if (!primary) return defaultSearchSuggestions;
	const terms = [
		primary.term,
		secondary?.term,
		`${primary.term} wallpaper`,
		`Minimal ${primary.term}`,
	];
	const unique = new Map<string, string>();
	for (const term of terms) {
		if (term && term.length <= queryLimit && !unique.has(term.toLowerCase())) {
			unique.set(term.toLowerCase(), term);
		}
	}
	return [...unique.values()].slice(0, 3);
}
