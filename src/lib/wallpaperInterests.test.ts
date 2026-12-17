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
		rememberWallpaperInterest(" Group B rally: 1986 ", signal);
		const feed = getWallpaperFeedTopics(loadWallpaperInterests(), []);
		expect(feed).toEqual([{ term: "Group B rally: 1986", slots }]);
		expect(getWallpaperSearchSuggestions(feed)).toContain("Group B rally: 1986 wallpaper");
	});

	it("adds a car search alongside an existing Unsplash interest", () => {
		settings.set("recordly.wallpaper-interests.v1", [
			"search:Gradient",
			"search:Mountains",
			"search:Mountains",
			"search:Mountains",
			"search:Mountains",
		]);
		rememberWallpaperInterest("Cars", "search");
		expect(getWallpaperFeedTopics(loadWallpaperInterests(), [])).toEqual([
			{ term: "Mountains", slots: 5 },
			{ term: "Cars", slots: 2 },
		]);
	});

	it("prioritizes favorites over applications and combines case variants", () => {
		rememberWallpaperInterest("Bauhaus", "apply");
		rememberWallpaperInterest("BAUHAUS", "search");
		rememberWallpaperInterest("cars", "favorite");
		expect(getWallpaperFeedTopics(loadWallpaperInterests(), ["cars"])).toEqual([
			{ term: "cars", slots: 5 },
			{ term: "BAUHAUS", slots: 4 },
		]);
	});

	it("drops local wallpaper names when migrating older history", () => {
		settings.set("recordly.wallpaper-interests.v2", [
			"Wallpaper 3",
			"Tahoe Light",
			"Custom wallpaper",
			"Gradient",
			"Mountains",
		]);
		expect(loadWallpaperInterests()).toEqual(["Mountains"]);
	});

	it("keeps a real search that shares a built-in wallpaper's name", () => {
		settings.set("recordly.wallpaper-interests.v2", ["Ventura"]);
		rememberWallpaperInterest("Ventura", "search");
		expect(loadWallpaperInterests()).toEqual(["Ventura"]);
	});
});
