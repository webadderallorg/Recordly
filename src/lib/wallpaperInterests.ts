import { readAppSetting, saveAppSetting } from "./appSettings";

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

function normalizeTerm(term: string): string {
	return term.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, queryLimit).trimEnd();
}

function terms(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.slice(-historyLimit)
		.filter((term): term is string => typeof term === "string")
		.map(normalizeTerm)
		.filter(Boolean);
}

function writeLocal(key: string, value: unknown) {
	try {
		globalThis.localStorage?.setItem(key, JSON.stringify(value));
	} catch {
		// Desktop settings may still be available when local storage is full.
	}
}

function history(key: string, additions: string[] = []) {
	const snapshot = readAppSetting(key);
	const saved = snapshot?.value as { terms?: unknown; ack?: string } | null;
	let local;
	try {
		local = JSON.parse(globalThis.localStorage?.getItem(key) ?? "null");
	} catch {
		// Ignore unreadable browser storage.
	}
	const cached = terms(local?.pending ?? local);
	const baseline = snapshot?.found ? terms(Array.isArray(saved) ? saved : saved?.terms) : cached;
	// Keep each offline action distinct, even when its term repeats. A desktop
	// acknowledgement covers the prefix through that action if local cleanup failed.
	const batches: Array<{ id: string; delta: string[] }> = Array.isArray(local?.batches)
		? local.batches
				.slice(-historyLimit)
				.filter(
					(item: unknown) => item && typeof (item as { id?: unknown }).id === "string",
				)
		: [];
	const ack = saved?.ack;
	const pending = batches.slice(batches.findIndex((batch) => batch.id === ack) + 1);
	const next = [
		...baseline,
		...pending.flatMap((batch) => terms(batch.delta)),
		...additions,
	].slice(-historyLimit);
	if (pending.length || additions.length) {
		const acknowledged = pending[pending.length - 1]?.id ?? ack;
		if (
			snapshot &&
			saveAppSetting(key, acknowledged ? { terms: next, ack: acknowledged } : next, snapshot)
		) {
			writeLocal(key, next);
		} else if (additions.length) {
			pending.push({ id: crypto.randomUUID(), delta: additions });
			writeLocal(key, { pending: baseline, batches: pending.slice(-historyLimit) });
		}
	}
	return next;
}

export function loadWallpaperInterests(accountId: string): string[] {
	return accountId ? history(historyKey(accountId)) : [];
}

export function rememberWallpaperInterest(
	accountId: string,
	text: string,
	signal: WallpaperInterestSignal,
) {
	const term = normalizeTerm(text);
	if (!term || !accountId) return;
	return history(historyKey(accountId), Array<string>(weights[signal]).fill(term));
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
