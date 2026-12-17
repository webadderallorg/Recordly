import { loadAppSetting, saveAppSetting } from "./appSettings";

// Device-wide histories have no verifiable owner. Never replay them as account searches.
function historyKey(accountId: string) {
	return `recordly.wallpaper-interests.v4.${accountId}`;
}
const historyLimit = 36;
const queryLimit = 150;
const defaultSearchSuggestions = ["Mountains", "Abstract", "Pastel"];
const weights = { search: 1, apply: 3, favorite: 4 } as const;

export type WallpaperInterestSignal = keyof typeof weights;
export type WallpaperFeedTopic = { term: string };

function readHistory(key: string): unknown {
	const saved = loadAppSetting<unknown>(key);

	try {
		const local = JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
		if (
			Array.isArray(local?.pending) &&
			local.pending.length <= historyLimit &&
			local.pending.every(
				(term: unknown) => typeof term === "string" && term.length <= queryLimit,
			)
		) {
			// Reconcile only against the desktop history that failed to update.
			// A stale pending marker can survive a successful sync when local storage is full.
			if (
				saved != null &&
				("base" in local
					? JSON.stringify(saved) !== JSON.stringify(local.base)
					: Array.isArray(saved) && saved.length > local.pending.length)
			)
				return saved;
			if (saveAppSetting(key, local.pending)) {
				try {
					globalThis.localStorage?.setItem(key, JSON.stringify(local.pending));
				} catch {
					// The repaired desktop value is already durable.
				}
			}
			return local.pending;
		}
		return saved ?? local;
	} catch {
		return saved;
	}
}

function normalizeTerm(term: string): string {
	return term.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, queryLimit).trimEnd();
}

export function loadWallpaperInterests(accountId: string): string[] {
	if (!accountId) return [];
	const stored = readHistory(historyKey(accountId));
	if (!Array.isArray(stored)) return [];
	return stored
		.filter((term): term is string => typeof term === "string")
		.map(normalizeTerm)
		.filter(Boolean)
		.slice(-historyLimit);
}

export function rememberWallpaperInterest(
	accountId: string,
	text: string,
	signal: WallpaperInterestSignal,
) {
	const term = normalizeTerm(text);
	if (!term || !accountId) return;
	const interestsKey = historyKey(accountId);
	const next = [
		...loadWallpaperInterests(accountId),
		...Array<string>(weights[signal]).fill(term),
	].slice(-historyLimit);
	const saved = saveAppSetting(interestsKey, next);
	try {
		globalThis.localStorage?.setItem(
			interestsKey,
			JSON.stringify(saved ? next : { pending: next, base: loadAppSetting(interestsKey) }),
		);
	} catch {
		// Desktop settings also store the history.
	}
	return next;
}

export function getWallpaperFeedTopics(history: readonly string[]): WallpaperFeedTopic[] {
	const ranking = new Map<string, { term: string; score: number }>();
	for (const term of [...history].reverse()) {
		const cleaned = normalizeTerm(term);
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		const entry = ranking.get(key);
		if (entry) entry.score += 1;
		else ranking.set(key, { term: cleaned, score: 1 });
	}

	return [...ranking.values()]
		.sort((first, second) => second.score - first.score)
		.slice(0, 2)
		.map(({ term }) => ({ term }));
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
