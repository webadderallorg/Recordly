import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useOptionalBilling } from "@/components/billing/BillingProvider";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/contexts/I18nContext";
import { copyTextToClipboard } from "@/lib/clipboard";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { getErrorMessage } from "../videoEditorUtils";
import type { Props } from "./cloudShareProps";
import { CLOUD_SHARE_ENDPOINT as DEFAULT_CLOUD_ENDPOINT } from "./endpoint";
import {
	getProjectShare,
	isDeletedProjectShareLink,
	isProjectShareStale,
	type ProjectShareLink,
	saveProjectShareLink,
	subscribeDeletedProjectShareLinks,
} from "./projectShareLinks";
import {
	checkShareCapacity,
	notifyShareCapacityChanged,
	PLUS_REQUIRED_MESSAGE,
	RECORDING_LIMIT_MESSAGE,
	STORAGE_FULL_MESSAGE,
} from "./shareCapacity";
import { useCloudShareCapacity } from "./useCloudShareCapacity";
export function useCloudShareController(props: Props) {
	const {
		projectRevision,
		existingShareUrl,
		linkIsStale,
		projectPath,
		projectSourcePath,
		openedSavedProject,
		filePath,
		projectTitle,
		prepareFile,
		preparationProgress = 0,
		onCancelPrepare,
		open: controlledOpen,
		onOpenChange,
		authToken,
		accountId,
		inline = false,
		onBusyChange,
		onRequestUpgrade,
		suppressSuccessToast,
	} = props;

	const { t } = useI18n();
	// Read through a ref: the billing context is recreated on every render.
	const billing = useOptionalBilling();
	const plan = billing?.loading ? undefined : billing?.status?.billing.plan;
	const upgrade = useRef<(() => void) | undefined>(undefined);
	upgrade.current =
		onRequestUpgrade ?? (billing ? () => billing.openPricing("share") : undefined);
	const knownFree = !authToken || plan === "free";

	const [internalOpen, setInternalOpen] = useState(false);

	const open = controlledOpen ?? internalOpen;

	const setOpen = useCallback(
		(nextOpen: boolean) => {
			onOpenChange?.(nextOpen);
			if (controlledOpen === undefined) setInternalOpen(nextOpen);
		},
		[controlledOpen, onOpenChange],
	);

	const [uploadId, setUploadId] = useState<string>();

	const [progress, setProgress] = useState(0);

	const [uploading, setUploading] = useState(false);

	useEffect(() => {
		onBusyChange?.(uploading);
	}, [uploading, onBusyChange]);

	const [phase, setPhase] = useState<"idle" | "preparing" | "uploading">("idle");

	const [error, setError] = useState<string>();

	const [shareUrl, setShareUrl] = useState<string>();

	const [savedShare, setSavedShare] = useState<ProjectShareLink>();
	const sessionLink = useRef<ProjectShareLink | undefined>(undefined);
	const storeLink = useCallback(
		(path: string, link: ProjectShareLink) => {
			try {
				saveProjectShareLink(path, link.url, {
					revision: link.revision,
					accountId: link.accountId,
				});
			} catch {
				toast.error(
					t(
						"editor.cloud.saveLinkFailed",
						"Share created, but its link could not be saved locally",
					),
				);
			}
		},
		[t],
	);

	useLayoutEffect(
		() =>
			subscribeDeletedProjectShareLinks((url) => {
				if (sessionLink.current?.url === url) sessionLink.current = undefined;
				setShareUrl((current) => (current === url ? undefined : current));
				setSavedShare((current) => (current?.url === url ? undefined : current));
			}),
		[],
	);

	const needsRegenerate = linkIsStale ?? isProjectShareStale(savedShare, projectRevision);

	const uploadLock = useRef(false);

	const [copied, setCopied] = useState(false);

	const shareLinkInput = useRef<HTMLInputElement>(null);

	const preparedFileRef = useRef<string | undefined>(undefined);

	const cancelRequestedRef = useRef(false);

	const activeUploadId = useRef<string | undefined>(undefined);

	const activeUploadAccountVersion = useRef<number | undefined>(undefined);

	const preparationLifecycle = useRef({ phase, onCancelPrepare });

	useLayoutEffect(() => {
		preparationLifecycle.current = { phase, onCancelPrepare };
	}, [phase, onCancelPrepare]);

	const currentProject = useRef({
		accountId,
		path: projectPath ?? null,
		source: projectSourcePath,
	});
	const savedForFirstTime = useRef(false);
	const accountVersion = useRef(0);

	useLayoutEffect(() => {
		const previous = currentProject.current;
		const path = projectPath ?? null;
		const source = projectSourcePath;
		if (
			previous.accountId === accountId &&
			previous.path === path &&
			previous.source === source
		)
			return;
		currentProject.current = { accountId, path, source };
		savedForFirstTime.current = Boolean(
			!openedSavedProject &&
				path &&
				!previous.path &&
				source &&
				previous.source === source &&
				previous.accountId === accountId,
		);
		if (savedForFirstTime.current) return;

		accountVersion.current++;
		if (uploadLock.current) {
			// Cancel the actual publication, not just its eventual UI result.
			cancelRequestedRef.current = true;
			if (phase === "preparing") onCancelPrepare?.();
			const id = activeUploadId.current;
			if (id) void window.electronAPI.cloudShareCancel(id).catch(() => undefined);
		}
		sessionLink.current = undefined;
		setError(undefined);
		setShareUrl(undefined);
		setSavedShare(undefined);
		setCopied(false);
	}, [projectPath, projectSourcePath, openedSavedProject, accountId, phase, onCancelPrepare]);

	useLayoutEffect(() => {
		const firstSave = savedForFirstTime.current;
		savedForFirstTime.current = false;
		if (firstSave && projectPath && sessionLink.current) {
			storeLink(projectPath, sessionLink.current);
		}
		if (uploading || uploadLock.current || (!inline && !open)) return;
		const share =
			sessionLink.current ??
			(projectPath ? getProjectShare(projectPath, accountId) : undefined);
		setSavedShare(share);
		const candidate = existingShareUrl ?? share?.url;
		const url = candidate && !isDeletedProjectShareLink(candidate) ? candidate : undefined;
		setShareUrl(url);
		if (url) setProgress(100);
	}, [projectPath, accountId, existingShareUrl, open, inline, uploading, storeLink]);

	const [title, setTitle] = useState(projectTitle);

	useEffect(() => setTitle(projectTitle), [projectTitle]);

	const [notes, setNotes] = useState("");
	const {
		setCapacity,
		checkingCapacity,
		capacityError,
		capacityIdentity,
		setCapacityIdentity,
		currentCapacityIdentity,
		verifiedCapacity,
		requiresPlus,
		recordingLimitReached,
		signInRequired,
		sessionRecovery,
		recoverSession,
		latestAuthToken,
	} = useCloudShareCapacity({
		authToken,
		accountId,
		plan,
		accountVersion,
		uploadId,
		activeUploadAccountVersion,
		activeUploadId,
		uploading,
	});

	useEffect(() => {
		if (phase === "preparing" && Number.isFinite(preparationProgress)) {
			setProgress((current) =>
				Math.max(current, Math.min(70, Math.round(preparationProgress * 0.7))),
			);
		}
	}, [phase, preparationProgress]);

	const discardPreparedFile = useCallback(() => {
		const preparedPath = preparedFileRef.current;
		preparedFileRef.current = undefined;
		if (preparedPath) void window.electronAPI.discardExportedTemp(preparedPath);
	}, []);

	useLayoutEffect(
		() => () => {
			// Invalidate awaited quota/export work before it can dispatch a new
			// upload after this component has left the editor.
			accountVersion.current++;
			cancelRequestedRef.current = true;
			if (preparationLifecycle.current.phase === "preparing")
				preparationLifecycle.current.onCancelPrepare?.();
			discardPreparedFile();
			const id = activeUploadId.current;
			if (id) void window.electronAPI.cloudShareCancel(id).catch(() => undefined);
		},
		[discardPreparedFile],
	);

	useEffect(() => {
		return window.electronAPI.onCloudShareProgress((next) => {
			if (
				next.uploadId !== activeUploadId.current ||
				activeUploadAccountVersion.current !== accountVersion.current
			)
				return;
			if (next.totalBytes <= 0 || !Number.isFinite(next.uploadedBytes)) return;
			setProgress((current) =>
				Math.max(
					current,
					Math.min(99, 70 + Math.round((next.uploadedBytes / next.totalBytes) * 29)),
				),
			);
		});
	}, []);

	const handleOpenChange = useCallback(
		(nextOpen: boolean) => {
			if (!nextOpen && uploading) return;
			setOpen(nextOpen);
			if (nextOpen) {
				setError(undefined);
				setCopied(false);
			} else {
				discardPreparedFile();
			}
		},
		[discardPreparedFile, setOpen, uploading],
	);

	const handleUpload = useCallback(async () => {
		if (uploadLock.current) return;
		if (knownFree && upgrade.current) {
			upgrade.current();
			return;
		}
		const operation = beginAppOperation("cloud.publish");
		uploadLock.current = true;
		// A generation also catches switching away and back to the same account.
		const uploadAccountVersion = accountVersion.current;
		const previousUrl = shareUrl;
		let completed = false;
		const isCurrentAccount = () => uploadAccountVersion === accountVersion.current;
		setUploading(true);
		setProgress(0);
		setPhase("idle");
		cancelRequestedRef.current = false;
		setError(undefined);
		setShareUrl(undefined);
		try {
			operation.step("check-capacity");
			if (!DEFAULT_CLOUD_ENDPOINT)
				throw new Error(
					t(
						"editor.cloud.sharingUnavailable",
						"Cloud sharing is not available in this build yet.",
					),
				);
			if (!authToken) throw new Error(t("editor.cloud.signInRequired"));
			const capacity = await checkShareCapacity(
				DEFAULT_CLOUD_ENDPOINT,
				authToken,
				recoverSession,
				true,
			);
			if (!isCurrentAccount()) return;
			setCapacity(capacity);
			setCapacityIdentity(currentCapacityIdentity);
			if (capacity.requiresPlus) {
				if (!upgrade.current)
					throw new Error(t("editor.cloud.plusRequired", PLUS_REQUIRED_MESSAGE));
				operation.finish("blocked");
				upgrade.current();
				return;
			}
			if (!capacity.available)
				throw new Error(
					capacity.recordingLimitReached
						? t("editor.cloud.recordingLimit", RECORDING_LIMIT_MESSAGE)
						: t("editor.cloud.storageFull", STORAGE_FULL_MESSAGE),
				);
			if (cancelRequestedRef.current) return;
			const nextUploadId = crypto.randomUUID();
			setUploadId(nextUploadId);
			activeUploadId.current = nextUploadId;
			activeUploadAccountVersion.current = uploadAccountVersion;
			setPhase("preparing");
			operation.step("prepare-export");
			let resolvedFilePath = filePath ?? preparedFileRef.current;
			if (!resolvedFilePath && window.electronAPI.cloudShareBeginExport) {
				// Arm the main-process observer before the exporter opens its output.
				await window.electronAPI
					.cloudShareBeginExport({
						endpoint: DEFAULT_CLOUD_ENDPOINT,
						token: latestAuthToken.current ?? authToken,
						title: title.trim() || projectTitle,
						uploadId: nextUploadId,
					})
					.catch(() => undefined);
				if (cancelRequestedRef.current || !isCurrentAccount()) return;
			}
			if (!resolvedFilePath) {
				resolvedFilePath = await prepareFile?.();
				if (cancelRequestedRef.current || !isCurrentAccount()) {
					if (resolvedFilePath)
						void window.electronAPI.discardExportedTemp(resolvedFilePath);
					return;
				}
				if (!resolvedFilePath) throw new Error(t("editor.cloud.prepareFailed"));
				preparedFileRef.current = resolvedFilePath;
			}
			setProgress((current) => Math.max(current, 70));
			setPhase("uploading");
			operation.step("upload");
			const result = await window.electronAPI.cloudShareUpload({
				filePath: resolvedFilePath,
				endpoint: DEFAULT_CLOUD_ENDPOINT,
				token: latestAuthToken.current,
				title: title.trim() || projectTitle,
				notes: notes.trim() || undefined,
				uploadId: nextUploadId,
			});
			if (!isCurrentAccount()) return;
			if (!result.success || !result.shareUrl) {
				operation.finish(result.canceled ? "cancelled" : "failed");
				if (result.error?.includes(PLUS_REQUIRED_MESSAGE) && upgrade.current) {
					upgrade.current();
				} else if (!result.canceled) {
					setError(result.error || t("editor.cloud.uploadFailed"));
				}
				return;
			}
			setProgress(100);
			setShareUrl(result.shareUrl);
			completed = true;
			operation.finish("succeeded");
			const link = {
				url: result.shareUrl,
				sharedAt: Date.now(),
				revision: projectRevision,
				accountId,
			};
			setSavedShare(link);
			sessionLink.current = link;
			const path = currentProject.current.path;
			if (path) storeLink(path, link);
			notifyShareCapacityChanged();
			if (!suppressSuccessToast) toast.success(t("editor.cloud.linkCreated"));
		} catch (cause) {
			if (!isCurrentAccount() || cancelRequestedRef.current) return;
			operation.finish("failed");
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			operation.finish("cancelled");
			if (
				!completed &&
				previousUrl &&
				!isDeletedProjectShareLink(previousUrl) &&
				isCurrentAccount()
			) {
				setShareUrl(previousUrl);
				setProgress(100);
			}
			const id = activeUploadId.current;
			if (id) void window.electronAPI.cloudShareCancel(id).catch(() => undefined);
			uploadLock.current = false;
			setUploading(false);
			setPhase("idle");
			setUploadId(undefined);
			activeUploadId.current = undefined;
			activeUploadAccountVersion.current = undefined;
		}
	}, [
		storeLink,
		knownFree,
		projectRevision,
		accountId,
		shareUrl,
		authToken,
		filePath,
		notes,
		prepareFile,
		projectTitle,
		title,
		t,
		suppressSuccessToast,
		currentCapacityIdentity,
		recoverSession,
		latestAuthToken,
		setCapacity,
		setCapacityIdentity,
	]);

	const handleCancel = useCallback(async () => {
		cancelRequestedRef.current = true;
		if (phase === "preparing") onCancelPrepare?.();
		if (uploadId) await window.electronAPI.cloudShareCancel(uploadId);
	}, [onCancelPrepare, phase, uploadId]);

	const copyShareUrl = useCallback(async () => {
		if (!shareUrl) return;
		try {
			await copyTextToClipboard(shareUrl);
			setCopied(true);
			toast.success(t("editor.cloud.linkCopied"));
		} catch {
			setCopied(false);
			shareLinkInput.current?.focus();
			shareLinkInput.current?.select();
			toast.error(t("editor.cloud.copyFailed"), { copyable: false });
		}
	}, [shareUrl, t]);
	const openShareUrl = useCallback(async () => {
		if (!shareUrl) return;
		try {
			const result = await window.electronAPI.openExternalUrl(shareUrl);
			if (!result.success) throw new Error(result.error);
		} catch (error) {
			toast.error(t("ui.couldNotOpenLink2"), { description: getErrorMessage(error) });
		}
	}, [shareUrl, t]);

	return {
		open,
		setOpen,
		progress,
		phase,
		uploading,
		checkingCapacity,
		error,
		shareUrl,
		needsRegenerate,
		copied,
		shareLinkInput,
		title,
		setTitle,
		notes,
		setNotes,
		signInRequired,
		capacityIdentity,
		currentCapacityIdentity,
		capacityError,
		verifiedCapacity,
		requiresPlus,
		recordingLimitReached,
		offerUpgrade: knownFree || requiresPlus ? upgrade.current : undefined,
		sessionRecovery,
		handleOpenChange,
		handleUpload,
		handleCancel,
		copyShareUrl,
		openShareUrl,
	};
}
