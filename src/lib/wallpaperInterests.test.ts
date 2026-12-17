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
		"search",
		"apply",
		"favorite",
	] as const)("suggests a local topic after a %s", (signal) => {
		rememberWallpaperInterest("alice", " Group B rally: 1986 ", signal);
		const feed = getWallpaperFeedTopics(loadWallpaperInterests("alice"));
		expect(feed).toEqual([{ term: "Group B rally: 1986" }]);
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
			{ term: "cars" },
			{ term: "BAUHAUS" },
		]);
	});

	it("keeps a real search that shares a built-in wallpaper's name", () => {
		settings.set("recordly.wallpaper-interests.v2", ["Ventura"]);
		rememberWallpaperInterest("alice", "Ventura", "search");
		expect(loadWallpaperInterests("alice")).toEqual(["Ventura"]);
	});
});

it("retains newer local interests when the desktop write fails and reconciles on recovery", () => {
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => storage.get(key),
		setItem: (key: string, value: string) => storage.set(key, value),
		removeItem: (key: string) => storage.delete(key),
	});
	let desktop: unknown = ["older"];
	let online = false;
	vi.stubGlobal("electronAPI", {
		getAppSetting: () => desktop,
		setAppSetting: (_: string, value: unknown) => {
			if (online) desktop = value;
			return online;
		},
	});
	try {
		rememberWallpaperInterest("account", "new", "search");
		expect(loadWallpaperInterests("account")).toEqual(["older", "new"]);
		online = true;
		vi.spyOn(localStorage, "setItem").mockImplementation(() => {
			throw Error("quota");
		});
		expect(loadWallpaperInterests("account")).toEqual(["older", "new"]);
		expect(desktop).toEqual(["older", "new"]);
		rememberWallpaperInterest("account", "latest", "search");
		expect(loadWallpaperInterests("account")).toEqual(["older", "new", "latest"]);
		expect(desktop).toEqual(["older", "new", "latest"]);
	} finally {
		vi.unstubAllGlobals();
	}
});
