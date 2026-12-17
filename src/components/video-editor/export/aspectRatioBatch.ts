import type { ExportFormat } from "@/lib/exporter";
import { ASPECT_RATIOS, type AspectRatio, isCustomAspectRatio } from "@/utils/aspectRatioUtils";
import type { ExportProjectKey } from "./exportBranchContext";
import { getExportFileName } from "./exportFileName";

/** Extra ratios offered next to the project's own ratio when exporting several formats. */
export const BATCH_EXPORT_ASPECT_RATIOS = ["16:9", "1:1", "4:5", "9:16"] as const;

export type AspectRatioBatchItem = {
	aspectRatio: AspectRatio;
	/** File name suffix, e.g. "16x9". Empty for a single, unchanged export. */
	suffix: string;
};

export type AspectRatioBatchStatus = "saved" | "cancelled" | "failed";

export type AspectRatioBatchResult = {
	completed: number;
	total: number;
	stopped: AspectRatioBatchStatus | null;
};

function isValidAspectRatio(value: string): value is AspectRatio {
	return (ASPECT_RATIOS as readonly string[]).includes(value) || isCustomAspectRatio(value);
}

export function getAspectRatioFileSuffix(aspectRatio: AspectRatio): string {
	return aspectRatio === "native" ? "original" : aspectRatio.replace(":", "x");
}

/**
 * The project's ratio always exports first. A plan with one item keeps the
 * plain file name so single-ratio exports behave exactly as before.
 */
export function buildAspectRatioBatchPlan(
	currentAspectRatio: AspectRatio,
	extraAspectRatios: readonly string[],
): AspectRatioBatchItem[] {
	const ratios: AspectRatio[] = [currentAspectRatio];
	for (const ratio of extraAspectRatios) {
		if (isValidAspectRatio(ratio) && !ratios.includes(ratio)) ratios.push(ratio);
	}
	if (ratios.length === 1) return [{ aspectRatio: currentAspectRatio, suffix: "" }];
	return ratios.map((aspectRatio) => ({
		aspectRatio,
		suffix: getAspectRatioFileSuffix(aspectRatio),
	}));
}

export function getBatchItemFileName(
	projectName: string | undefined,
	format: ExportFormat,
	item: AspectRatioBatchItem,
): string {
	return getExportFileName(projectName, format, item.suffix || undefined);
}

/**
 * Once the first file is saved, later files reuse the name the user chose,
 * swapping the ratio suffix ("Demo-16x9 2.mp4" + 9:16 -> "Demo-9x16.mp4").
 */
export function deriveBatchSiblingFileName(
	savedPath: string,
	firstItem: AspectRatioBatchItem,
	item: AspectRatioBatchItem,
	format: ExportFormat,
): string {
	const savedName = savedPath.split(/[\\/]/).pop() ?? "";
	let stem = savedName.replace(/\.[^.]+$/, "");
	const firstSuffix = `-${firstItem.suffix}`;
	const suffixAt = stem.lastIndexOf(firstSuffix);
	if (
		firstItem.suffix &&
		suffixAt > 0 &&
		/^(?: \d+)?$/.test(stem.slice(suffixAt + firstSuffix.length))
	) {
		stem = stem.slice(0, suffixAt);
	}
	return getExportFileName(stem, format, item.suffix || undefined);
}

/** Overall percentage for item `index` (0-based) currently at `itemPercent`. */
export function getBatchProgressPercent(index: number, total: number, itemPercent: number): number {
	if (total <= 1) return itemPercent;
	const safeItem = Math.max(0, Math.min(100, Number.isFinite(itemPercent) ? itemPercent : 0));
	const safeIndex = Math.max(0, Math.min(total - 1, index));
	return ((safeIndex + safeItem / 100) / total) * 100;
}

/** Runs each item in order and stops at the first cancel, failure, or unsaved file. */
export async function runAspectRatioBatch(
	plan: readonly AspectRatioBatchItem[],
	runItem: (item: AspectRatioBatchItem, index: number) => Promise<AspectRatioBatchStatus>,
	isCancelled: () => boolean = () => false,
): Promise<AspectRatioBatchResult> {
	let completed = 0;
	for (const [index, item] of plan.entries()) {
		if (isCancelled()) return { completed, total: plan.length, stopped: "cancelled" };
		const status = await runItem(item, index);
		if (status !== "saved") return { completed, total: plan.length, stopped: status };
		completed += 1;
	}
	return { completed, total: plan.length, stopped: null };
}

/**
 * Whether two files of one multi-ratio export come from the same project. Ids
 * only count when both sides have them, so saving an untitled project mid-run
 * (which gives it a path) doesn't stop the batch.
 */
export function isSameExportProject(a: ExportProjectKey, b: ExportProjectKey): boolean {
	if (a.videoPath !== b.videoPath) return false;
	if (a.projectId && b.projectId && a.projectId !== b.projectId) return false;
	if (a.projectPath && b.projectPath && a.projectPath !== b.projectPath) return false;
	return true;
}
