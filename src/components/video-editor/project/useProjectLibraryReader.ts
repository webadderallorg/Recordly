import { useCallback, useEffect, useRef } from "react";
import { beginAppOperation, recordAppDiagnostic } from "@/lib/feedback/diagnostics";
import type { useProjectState } from "../state/useProjectState";

type LibrarySetters = Pick<
	ReturnType<typeof useProjectState>,
	"setProjectLibraryEntries" | "setProjectLibraryError" | "setProjectLibraryLoading"
>;

export function useProjectLibraryReader({
	setProjectLibraryEntries,
	setProjectLibraryError,
	setProjectLibraryLoading,
}: LibrarySetters) {
	const thumbnailUpdates = useRef(
		new Map<string, { thumbnailPath: string; updatedAt: number }>(),
	);
	const refreshProjectLibrary = useCallback(
		async (parentOperationId?: string, read = () => window.electronAPI.listProjectFiles()) => {
			const operation = beginAppOperation("project.library-load", parentOperationId);
			const started = performance.now();
			recordAppDiagnostic("project library load started");
			setProjectLibraryLoading(true);
			try {
				operation.step("list-files");
				const result = await read();
				if (!result.success) {
					throw new Error(result.error || "Failed to load project library");
				}

				operation.step("apply-entries");
				setProjectLibraryEntries(
					result.entries.map((entry) => {
						const ready = thumbnailUpdates.current.get(entry.path);
						return ready?.updatedAt === entry.updatedAt
							? { ...entry, thumbnailPath: ready.thumbnailPath }
							: entry;
					}),
				);
				const paths = new Set(result.entries.map((entry) => entry.path));
				for (const key of thumbnailUpdates.current.keys()) {
					if (!paths.has(key)) thumbnailUpdates.current.delete(key);
				}
				setProjectLibraryError(result.warning ?? null);
				if (result.warning)
					recordAppDiagnostic("project library folder unavailable", result.warning);
				operation.finish("succeeded");
				recordAppDiagnostic(
					`project library loaded count=${result.entries.length} elapsedMs=${Math.round(performance.now() - started)}`,
				);
			} catch (projectLibraryError) {
				operation.finish("failed");
				console.warn("Unable to refresh project library:", projectLibraryError);
				recordAppDiagnostic(
					`project library load failed elapsedMs=${Math.round(performance.now() - started)}`,
					projectLibraryError,
				);
				setProjectLibraryError(
					projectLibraryError instanceof Error
						? projectLibraryError.message
						: String(projectLibraryError),
				);
			} finally {
				setProjectLibraryLoading(false);
			}
		},
		[setProjectLibraryEntries, setProjectLibraryError, setProjectLibraryLoading],
	);

	useEffect(
		() =>
			window.electronAPI.onProjectThumbnailReady?.((ready) => {
				thumbnailUpdates.current.set(ready.path, ready);
				setProjectLibraryEntries((entries) =>
					entries.map((entry) =>
						entry.path === ready.path && entry.updatedAt === ready.updatedAt
							? { ...entry, thumbnailPath: ready.thumbnailPath }
							: entry,
					),
				);
			}),
		[setProjectLibraryEntries],
	);
	return refreshProjectLibrary;
}
