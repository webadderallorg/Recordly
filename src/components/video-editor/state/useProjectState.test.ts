import { expect, it } from "vitest";
import type { ProjectLibraryEntry } from "../ProjectBrowserDialog";
import { resolveCurrentProjectCards } from "./useProjectState";

function project(path: string, isCurrent: boolean): ProjectLibraryEntry {
	return {
		path,
		name: path,
		updatedAt: 1,
		thumbnailPath: null,
		isCurrent,
		isInProjectsDirectory: true,
	};
}

it("keeps the active project correct when a delayed Home listing reflects the previous project", () => {
	const oldList = [
		project("/projects/a.recordly", true),
		project("/projects/b.recordly", false),
		project("/projects/c.recordly", false),
	];
	const updated = resolveCurrentProjectCards(oldList, "/projects/b.recordly");
	expect(updated.map(({ isCurrent }) => isCurrent)).toEqual([false, true, false]);
	expect(updated[2]).toBe(oldList[2]);
	expect(oldList[0].isCurrent).toBe(true);
});

it("does not mark a previous project current when no project is actually loaded", () => {
	const oldList = [project("/projects/a.recordly", true)];
	expect(resolveCurrentProjectCards(oldList, null)[0].isCurrent).toBe(false);
});
