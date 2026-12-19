import { type ComponentProps, useState } from "react";
import { createRoot } from "react-dom/client";
import { BillingSessionProvider, useOptionalBilling } from "@/components/billing/BillingProvider";
import { EditorExportMenu } from "@/components/video-editor/layout/EditorExportMenu";
import { I18nProvider, useI18n } from "@/contexts/I18nContext";
import { ShortcutsProvider } from "@/contexts/ShortcutsContext";
import "@/index.css";
import { CloudShareButton } from "@/components/video-editor/cloud/CloudShareButton";
import { removeProjectShareLinksByUrl } from "@/components/video-editor/cloud/projectShareLinks";
import { loadEditorPreferences } from "@/components/video-editor/editorPreferences";
import { useExportSettings } from "@/components/video-editor/export/useExportSettings";
import { fixturePlusStatus } from "./fixturePlusStatus";

const noop = () => undefined;
const freePlan = new URLSearchParams(location.search).has("free");
const fixtureUser = {
	id: "fixture-account",
	app_metadata: {},
	user_metadata: {},
	aud: "authenticated",
	created_at: "2026-01-01T00:00:00Z",
};
let begunUploadId: string | undefined;
let finishUpload: (() => void) | undefined;
let finishPreparation: (() => void) | undefined;
const pendingCapacityChecks: (() => void)[] = [];
let capacityChecks = 0;
let reportUpload:
	| ((event: { uploadId: string; uploadedBytes: number; totalBytes: number }) => void)
	| undefined;
window.electronAPI = {
	probeNativeVideoMetadata: async () => ({
		success: true,
		metadata: { duration: 10, frameRate: 30 },
	}),
	saveExportedVideo: async (data: ArrayBuffer, name: string) => {
		document.documentElement.dataset.timelineFile = name;
		document.documentElement.dataset.timeline = new TextDecoder().decode(data);
		return { success: true };
	},
	writeClipboardText: async (text: string) => {
		document.documentElement.dataset.copiedShareUrl = text;
		return { success: true };
	},
	cloudShareBeginExport: async ({ uploadId }: { uploadId: string }) => {
		begunUploadId = uploadId;
		return { success: true };
	},
	cloudBilling: async ({ token }: { token: string }) => {
		if (new URLSearchParams(location.search).has("failed-capacity")) {
			return { success: false, error: "Fixture cloud storage check failed" };
		}
		if (new URLSearchParams(location.search).has("controlled-capacity")) {
			document.documentElement.dataset.capacityChecks = String(++capacityChecks);
			await new Promise<void>((resolve) => pendingCapacityChecks.push(resolve));
		}
		const full = token === "fixture" && new URLSearchParams(location.search).has("full");
		const result = fixturePlusStatus(1, 500, full && !freePlan ? 500 : 0);
		if (!freePlan || !result.success) return result;
		return {
			...result,
			billing: { ...result.billing, plan: "free", subscriptionStatus: null },
			usage: { ...result.usage, recordings: full ? 5 : 4, recordingLimit: 5 },
		};
	},
	onCloudShareProgress: (callback: typeof reportUpload) => {
		reportUpload = callback;
		return () => {
			reportUpload = undefined;
		};
	},
	discardExportedTemp: async (filePath: string) => {
		document.documentElement.dataset.discardedTemp = filePath;
		return {};
	},
	cloudShareUpload: async ({ uploadId }: { uploadId: string }) => {
		document.documentElement.dataset.uploadStarted = "true";
		document.body.dataset.shareUploadIdPreserved = String(uploadId === begunUploadId);
		await new Promise((resolve) => setTimeout(resolve, 800));
		reportUpload?.({ uploadId, uploadedBytes: 50, totalBytes: 100 });
		if (new URLSearchParams(location.search).has("controlled")) {
			await new Promise<void>((resolve) => {
				finishUpload = resolve;
			});
		} else {
			await new Promise((resolve) => setTimeout(resolve, 12000));
		}
		if (new URLSearchParams(location.search).has("fail"))
			throw new Error("Fixture old-account upload failed");
		return { success: true, shareUrl: "https://example.test/s/preview" };
	},
	cloudShareCancel: async (uploadId: string) => {
		document.documentElement.dataset.canceledUpload = uploadId;
		document.documentElement.dataset.canceledExpectedUpload = String(
			uploadId === begunUploadId,
		);
		return { success: true };
	},
} as unknown as typeof window.electronAPI;
function Preview() {
	const billing = useOptionalBilling();
	const [mounted, setMounted] = useState(true);
	const [open, setOpen] = useState(false);
	const [openedSavedProject, setOpenedSavedProject] = useState(false);
	const [projectPath, setProjectPath] = useState(() =>
		new URLSearchParams(location.search).has("saved") ? "/fixture.recordly" : undefined,
	);
	const [authToken, setAuthToken] = useState<string | undefined>("fixture");
	const [accountId, setAccountId] = useState<string | undefined>("fixture-account");
	const [percentage, setPercentage] = useState(0);
	const [isExporting, setIsExporting] = useState(false);
	const { t } = useI18n();
	const [preferences] = useState(loadEditorPreferences);
	const exportSettings = useExportSettings(preferences, [], []);
	const props = {
		projectPath,
		projectSourcePath: "/fixture.mp4",
		timelineEdits: { clips: [], trims: [], hasSpeedChanges: false },
		openedSavedProject,
		projectRevision: new URLSearchParams(location.search).has("edited")
			? "revision-2"
			: "revision-1",
		t,
		projectTitle: "Preview",
		authToken,
		accountId,
		shareRequestNonce: 0,
		exportSettings,
		exportSession: {
			showExportDropdown: open,
			setShowExportDropdown: setOpen,
			exportProgress: { percentage },
			isExporting,
			exportError: new URLSearchParams(location.search).has("export-error")
				? "[VIDEO_DECODE_ENCODING_ERROR] sourceTimeSec=0.500"
				: undefined,
		},
		exportDimensions: {
			gifOutputDimensions: { width: 800, height: 450 },
			mp4OutputDimensions: Object.fromEntries(
				["hd", "custom", "medium", "good", "high", "source"].map((quality) => [
					quality,
					{ width: 1920, height: 1080 },
				]),
			),
		},
		exportStatus: {},
		handleOpenExportDropdown: () => setOpen(true),
		handleExportDropdownClose: () => setOpen(false),
		handleCancelExport: () => {
			document.documentElement.dataset.preparationCanceled = "true";
			setOpen(false);
		},
		handleStartExportFromDropdown: noop,
		prepareExportForShare: async () => {
			document.body.dataset.shareArmedBeforeExport = String(Boolean(begunUploadId));
			document.documentElement.dataset.preparationStarted = "true";
			setPercentage(0);
			setIsExporting(true);
			if (new URLSearchParams(location.search).has("controlled-preparation")) {
				await new Promise<void>((resolve) => {
					finishPreparation = resolve;
				});
			}
			await new Promise((resolve) => setTimeout(resolve, 800));
			setPercentage(50);
			await new Promise((resolve) => setTimeout(resolve, 800));
			setPercentage(100);
			setIsExporting(false);
			return "synthetic-preview.mp4";
		},
		onRequestShareSignIn: noop,
	} as unknown as ComponentProps<typeof EditorExportMenu>;
	return (
		<div className="flex justify-end p-12">
			{freePlan && (
				<output data-testid="fixture-plan">{billing?.status?.billing.plan}</output>
			)}
			{freePlan && (
				<output data-testid="fixture-pricing-open">{String(billing?.pricingOpen)}</output>
			)}
			{new URLSearchParams(location.search).has("controlled-capacity") && (
				<button
					type="button"
					onClick={() => pendingCapacityChecks.splice(0).forEach((resolve) => resolve())}
				>
					Fixture finish capacity checks
				</button>
			)}
			{new URLSearchParams(location.search).has("switch") && (
				<div>
					<button
						type="button"
						onClick={() =>
							removeProjectShareLinksByUrl("https://example.test/s/original")
						}
					>
						Fixture delete original share
					</button>
					<button type="button" onClick={() => setProjectPath("/fixture.recordly")}>
						Fixture first project save
					</button>
					<button
						type="button"
						onClick={() => {
							setOpenedSavedProject(true);
							setProjectPath("/different.recordly");
						}}
					>
						Fixture switch project
					</button>
					<button type="button" onClick={() => setMounted(false)}>
						Fixture unmount sharing
					</button>
					<button type="button" onClick={() => setMounted(true)}>
						Fixture mount sharing
					</button>
					<button type="button" onClick={() => finishPreparation?.()}>
						Fixture finish preparation
					</button>
					<button type="button" onClick={() => finishUpload?.()}>
						Fixture finish upload
					</button>
					<button type="button" onClick={() => setAuthToken("refreshed-fixture")}>
						Fixture refresh token
					</button>
					<button
						type="button"
						onClick={() => {
							setAuthToken(undefined);
							setAccountId(undefined);
						}}
					>
						Fixture sign out
					</button>
					<button
						type="button"
						onClick={() => {
							setAuthToken("other");
							setAccountId("other-account");
						}}
					>
						Fixture switch account
					</button>
				</div>
			)}
			{mounted &&
				(new URLSearchParams(location.search).has("stale-prop") ? (
					<CloudShareButton
						inline
						projectTitle="Preview"
						authToken={authToken}
						accountId={accountId}
						existingShareUrl="https://example.test/s/original"
					/>
				) : (
					<ShortcutsProvider>
						<EditorExportMenu {...props} />
					</ShortcutsProvider>
				))}
		</div>
	);
}
createRoot(document.getElementById("root")!).render(
	<I18nProvider>
		{freePlan ? (
			<BillingSessionProvider
				auth={{ user: fixtureUser, accessToken: "fixture", loading: false }}
			>
				<Preview />
			</BillingSessionProvider>
		) : (
			<Preview />
		)}
	</I18nProvider>,
);
