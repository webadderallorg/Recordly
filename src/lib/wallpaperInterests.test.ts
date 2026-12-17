import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getWallpaperFeedTopics,
	getWallpaperSearchSuggestions,
	loadWallpaperInterests,
	rememberWallpaperInterest,
} from "./wallpaperInterests";

describe("wallpaper interests", () => {
	const settings = new Map<string, unknown>();

	beforeEach(() => {
		settings.clear();
		vi.stubGlobal("electronAPI", {
			getAppSetting: (key: string) => settings.get(key),
			setAppSetting: (key: string, value: unknown) => {
				settings.set(key, value);
				return true;
			},
		});
		vi.stubGlobal("localStorage", undefined);
	});

	afterEach(() => vi.unstubAllGlobals());

	it.each([
		["search", 2],
		["apply", 4],
		["favorite", 5],
	] as const)("gives an arbitrary topic room in the feed after a %s", (signal, slots) => {
		rememberWallpaperInterest("alice", " Group B rally: 1986 ", signal);
		const feed = getWallpaperFeedTopics(loadWallpaperInterests("alice"));
		expect(feed).toEqual([{ term: "Group B rally: 1986", slots }]);
		expect(getWallpaperSearchSuggestions(feed)).toContain("Group B rally: 1986 wallpaper");
	});

	it("does not send shared or another account's terms into the feed", () => {
		settings.set("recordly.wallpaper-interests.v3", ["Shared history"]);
		rememberWallpaperInterest("alice", "Ocean", "search");
		expect(loadWallpaperInterests("bob")).toEqual([]);
		rememberWallpaperInterest("bob", "Lake", "search");
		expect(loadWallpaperInterests("alice")).toEqual(["Ocean"]);
		expect(loadWallpaperInterests("bob")).toEqual(["Lake"]);
	});

	it("prioritizes favorites over applications and combines case variants", () => {
		rememberWallpaperInterest("alice", "Bauhaus", "apply");
		rememberWallpaperInterest("alice", "BAUHAUS", "search");
		rememberWallpaperInterest("alice", "cars", "favorite");
		rememberWallpaperInterest("alice", "cars", "search");
		expect(getWallpaperFeedTopics(loadWallpaperInterests("alice"))).toEqual([
			{ term: "cars", slots: 5 },
			{ term: "BAUHAUS", slots: 4 },
		]);
	});

	it("keeps a real search that shares a built-in wallpaper's name", () => {
		settings.set("recordly.wallpaper-interests.v2", ["Ventura"]);
		rememberWallpaperInterest("alice", "Ventura", "search");
		expect(loadWallpaperInterests("alice")).toEqual(["Ventura"]);
	});
});
