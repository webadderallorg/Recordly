import type { RefObject } from "react";
import type { useOptionalBilling } from "@/components/billing/BillingProvider";
import type { ExportSettings } from "@/lib/exporter/types";
import type { createExportDiagnostics } from "@/lib/feedback/exportDiagnostics";
import type { AspectRatio } from "@/utils/aspectRatioUtils";
import type { createSmokeExportProgressSampler } from "../smokeExportProgress";
import type { PendingExportSave } from "./exportPersistence";
import type { ExportRunnerInput } from "./exportRunnerSupport";

export interface ExportRunOptions {
	destination?: "download" | "share";
	/** Renders this aspect ratio instead of the editor's current one. */
	aspectRatio?: AspectRatio;
	/** Overrides the suggested file name. */
	fileName?: string;
	/** Saves next to this previously exported file instead of asking for a path. */
	saveBesidePath?: string;
	onSaved?: (path: string) => void;
}
export interface ExportBranchContext {
	input: ExportRunnerInput & { videoPath: string };
	settings: ExportSettings;
	options?: ExportRunOptions;
	billingRef: RefObject<ReturnType<typeof useOptionalBilling>>;
	previewWidth: number;
	previewHeight: number;
	effectiveShadowIntensity: number;
	diagnostics: ReturnType<typeof createExportDiagnostics>;
	smokeExportStartedAt: number | null;
	recordSmokeProgress: ReturnType<typeof createSmokeExportProgressSampler>["record"];
	smokeProgressSamples: ReturnType<typeof createSmokeExportProgressSampler>["samples"];
	exportWasCancelled: () => boolean;
	discardCancelledTemp: (pending: PendingExportSave) => Promise<void>;
	recordSuccessfulExport: () => void;
}
export type ExportBranchOutcome = { exit: false } | { exit: true; path?: string };
