import { afterEach, expect, it, vi } from "vitest";
import {
	migrateProjectFolders,
	readProjectFolders,
	updateProjectFolders,
} from "./projectFolderStorage";

const legacy = [{ id: "work", name: "Work", color: "#123abc", paths: ["/demo.recordly"] }];

function installStorage() {
	let saved: unknown = null;
	const get = vi.fn<Window["electronAPI"]["getAppSettingWithStatus"]>(() => ({
		success: true,
		found: saved !== null,
		value: saved,
	}));
	const set = vi.fn(
		(_key: string, value: unknown, _expected: { found: boolean; value: unknown }) => {
			saved = structuredClone(value);
			return true;
		},
	);
	const browserStorage = {
		getItem: vi.fn(() => JSON.stringify(legacy)),
		setItem: vi.fn(),
	};
	vi.stubGlobal("window", { electronAPI: { getAppSettingWithStatus: get, setAppSetting: set } });
	vi.stubGlobal("localStorage", browserStorage);
	return { get, set, browserStorage };
}

afterEach(() => vi.unstubAllGlobals());

it("migrates legacy folders and keeps names, colours and projects after the renderer origin changes", () => {
	const { set, browserStorage } = installStorage();
	expect(readProjectFolders()).toEqual(legacy);
	migrateProjectFolders();
	expect(set).toHaveBeenCalledWith("recordly.project-folders.v1", legacy, {
		found: false,
		value: null,
	});
	browserStorage.getItem.mockReset();
	expect(readProjectFolders()).toEqual(legacy);
	expect(browserStorage.getItem).not.toHaveBeenCalled();
	expect(browserStorage.setItem).not.toHaveBeenCalled();
});

it("does not import stale legacy folders after the user deletes the last folder", () => {
	const { set } = installStorage();
	migrateProjectFolders();
	updateProjectFolders(() => []);
	set.mockClear();
	migrateProjectFolders();
	expect(readProjectFolders()).toEqual([]);
	expect(set).not.toHaveBeenCalled();
});

it("leaves the legacy copy available after a failed migration and refuses writes after a read failure", () => {
	const { get, set, browserStorage } = installStorage();
	set.mockReturnValueOnce(false);
	expect(() => migrateProjectFolders()).toThrow();
	expect(readProjectFolders()).toEqual(legacy);
	expect(browserStorage.setItem).not.toHaveBeenCalled();
	set.mockClear();
	get.mockReturnValueOnce({ success: false, value: null });
	expect(() => updateProjectFolders(() => [])).toThrow();
	expect(set).not.toHaveBeenCalled();
	migrateProjectFolders();
	expect(readProjectFolders()).toEqual(legacy);
});

it("reapplies the operation to the latest folders after another editor saves", () => {
	const { get, set } = installStorage();
	const competing = [...legacy, { id: "other", name: "Other", color: "#123abc", paths: [] }];
	migrateProjectFolders();
	set.mockImplementationOnce(() => {
		get.mockReturnValueOnce({ success: true, found: true, value: competing });
		return false;
	});
	const mine = { id: "mine", name: "Mine", color: "#123abc", paths: [] };
	expect(updateProjectFolders((folders) => [...folders, mine])).toEqual([...competing, mine]);
	expect(readProjectFolders()).toEqual([...competing, mine]);
});
