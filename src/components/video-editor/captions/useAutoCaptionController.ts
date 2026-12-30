import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "@/components/ui/toast";
import { useScopedT } from "@/contexts/I18nContext";
import { type CaptionModelId, getCaptionModel, isCaptionModelId } from "@/shared/captionModels";
import { resolveAutoCaptionSourcePath } from "../autoCaptionSource";
import { type CaptionEditTarget, updateCaptionCuesForEditedTarget } from "../captionEditing";
import { resolveVideoUrl } from "../projectPersistence";
import type { AutoCaptionSettings, CaptionCue } from "../types";
import { getErrorMessage } from "../videoEditorUtils";

const captionFailureToast = { id: "auto-caption-generation-failed", duration: 10_000 };

type DownloadStatus = "idle" | "downloading" | "downloaded" | "error";
type Translator = (
	key: string,
	fallback?: string,
	params?: Record<string, string | number>,
) => string;

export type CommitTranscription = (apply: () => boolean) => Promise<boolean>;

interface UseAutoCaptionControllerParams {
	t: Translator;
	projectPath: string | null;
	videoPath: string | null;
	setVideoPath: Dispatch<SetStateAction<string | null>>;
	videoSourcePath: string | null;
	setVideoSourcePath: Dispatch<SetStateAction<string | null>>;
	webcamSourcePath: string | null;
	whisperExecutablePath: string | null;
	setWhisperExecutablePath: Dispatch<SetStateAction<string | null>>;
	whisperModelPath: string | null;
	setWhisperModelPath: Dispatch<SetStateAction<string | null>>;
	downloadedWhisperModelPath: string | null;
	setDownloadedWhisperModelPath: Dispatch<SetStateAction<string | null>>;
	whisperModelDownloadStatus: DownloadStatus;
	setWhisperModelDownloadStatus: Dispatch<SetStateAction<DownloadStatus>>;
	setWhisperModelDownloadProgress: Dispatch<SetStateAction<number>>;
	isGeneratingCaptions: boolean;
	setIsGeneratingCaptions: Dispatch<SetStateAction<boolean>>;
	autoCaptionSettings: AutoCaptionSettings;
	setAutoCaptionSettings: Dispatch<SetStateAction<AutoCaptionSettings>>;
	setAutoCaptions: Dispatch<SetStateAction<CaptionCue[]>>;
	syncActiveVideoSource: (sourcePath: string, webcamPath?: string | null) => Promise<void>;
}

export function useAutoCaptionController({
	projectPath,
	t,
	videoPath,
	setVideoPath,
	videoSourcePath,
	setVideoSourcePath,
	webcamSourcePath,
	whisperExecutablePath,
	setWhisperExecutablePath,
	setWhisperModelPath,
	downloadedWhisperModelPath,
	setDownloadedWhisperModelPath,
	whisperModelDownloadStatus,
	setWhisperModelDownloadStatus,
	setWhisperModelDownloadProgress,
	isGeneratingCaptions,
	setIsGeneratingCaptions,
	setAutoCaptionSettings,
	setAutoCaptions,
	syncActiveVideoSource,
}: UseAutoCaptionControllerParams) {
	const te = useScopedT("editing");
	const captionGenerationInFlightRef = useRef(false);
	const activeSourceRef = useRef({ videoSourcePath, videoPath });
	activeSourceRef.current = { videoSourcePath, videoPath };

	const [captionModelId, setCaptionModelId] = useState<CaptionModelId>(() => {
		const saved = window.electronAPI.getAppSetting?.("recordly.captions.model");
		return isCaptionModelId(saved) ? saved : "parakeet-v3";
	});
	const selectedModelRef = useRef(captionModelId);
	selectedModelRef.current = captionModelId;
	const modelOperationRef = useRef(false);
	const [captionModelLoading, setCaptionModelLoading] = useState(true);
	const [modelOperationActive, setModelOperationActive] = useState(false);

	// Legacy path/state names remain compatible with saved editor preferences.
	// Every selection is resolved against a verified managed installation.
	useEffect(() => {
		let disposed = false;
		let receivedProgress = false;
		setCaptionModelLoading(true);
		setWhisperModelPath(null);
		setDownloadedWhisperModelPath(null);
		setWhisperModelDownloadStatus("idle");
		setWhisperModelDownloadProgress(0);
		const unsubscribe = window.electronAPI.onCaptionModelDownloadProgress((state) => {
			if (disposed || state.modelId !== captionModelId) return;
			receivedProgress = true;
			setCaptionModelLoading(false);
			setWhisperModelDownloadStatus(state.status);
			setWhisperModelDownloadProgress(state.progress);
			const path = state.status === "downloaded" ? (state.path ?? null) : null;
			setDownloadedWhisperModelPath(path);
			setWhisperModelPath(path);
		});
		void window.electronAPI
			.getCaptionModelStatus(captionModelId)
			.then((result) => {
				if (disposed || receivedProgress) return;
				const installed = result.success && result.exists && result.path;
				setDownloadedWhisperModelPath(installed || null);
				setWhisperModelPath(installed || null);
				setWhisperModelDownloadStatus(
					installed ? "downloaded" : result.success ? "idle" : "error",
				);
				setWhisperModelDownloadProgress(installed ? 100 : 0);
				setCaptionModelLoading(false);
			})
			.catch(() => {
				if (!disposed && !receivedProgress) {
					setWhisperModelDownloadStatus("error");
					setCaptionModelLoading(false);
				}
			});
		return () => {
			disposed = true;
			unsubscribe?.();
		};
	}, [
		captionModelId,
		setDownloadedWhisperModelPath,
		setWhisperModelDownloadProgress,
		setWhisperModelDownloadStatus,
		setWhisperModelPath,
	]);

	const handleCaptionModelChange = useCallback(
		(modelId: CaptionModelId) => {
			if (
				modelId === captionModelId ||
				!isCaptionModelId(modelId) ||
				modelOperationRef.current ||
				captionGenerationInFlightRef.current ||
				isGeneratingCaptions ||
				whisperModelDownloadStatus === "downloading"
			)
				return;
			selectedModelRef.current = modelId;
			setCaptionModelLoading(true);
			setWhisperModelPath(null);
			setDownloadedWhisperModelPath(null);
			setWhisperModelDownloadStatus("idle");
			setWhisperModelDownloadProgress(0);
			setCaptionModelId(modelId);
			window.electronAPI.setAppSetting?.("recordly.captions.model", modelId);
		},
		[
			captionModelId,
			isGeneratingCaptions,
			whisperModelDownloadStatus,
			setWhisperModelPath,
			setDownloadedWhisperModelPath,
			setWhisperModelDownloadStatus,
			setWhisperModelDownloadProgress,
		],
	);

	const handlePickWhisperExecutable = useCallback(async () => {
		const result = await window.electronAPI.openWhisperExecutablePicker();
		if (!result.success || !result.path) return;
		setWhisperExecutablePath(result.path);
		toast.success(te("whisperExecutableSelected", "Whisper executable selected"));
	}, [setWhisperExecutablePath, te]);

	const downloadSelectedModel = useCallback(async () => {
		setWhisperModelDownloadStatus("downloading");
		setWhisperModelDownloadProgress(0);
		try {
			const result = await window.electronAPI.downloadCaptionModel(captionModelId);
			if (!result.success || !result.path)
				throw new Error(result.error ?? "Model download did not complete.");
			if (selectedModelRef.current !== captionModelId) return null;
			setDownloadedWhisperModelPath(result.path);
			setWhisperModelPath(result.path);
			setWhisperModelDownloadStatus("downloaded");
			setWhisperModelDownloadProgress(100);
			return result.path;
		} catch (error) {
			if (selectedModelRef.current === captionModelId) setWhisperModelDownloadStatus("error");
			toast.error(te("captionModelDownloadFailed", "Failed to download caption model"), {
				description: getErrorMessage(error),
			});
			return null;
		}
	}, [
		captionModelId,
		setDownloadedWhisperModelPath,
		setWhisperModelDownloadProgress,
		setWhisperModelDownloadStatus,
		setWhisperModelPath,
		te,
	]);

	// Retain the download-only controller API, sharing the same first-use flow.
	const handleDownloadWhisperSmallModel = useCallback(async () => {
		if (
			modelOperationRef.current ||
			whisperModelDownloadStatus === "downloading" ||
			captionGenerationInFlightRef.current
		)
			return;
		modelOperationRef.current = true;
		setModelOperationActive(true);
		try {
			await downloadSelectedModel();
		} finally {
			modelOperationRef.current = false;
			setModelOperationActive(false);
		}
	}, [downloadSelectedModel, whisperModelDownloadStatus]);

	const handlePickWhisperModel = useCallback(async () => {
		const result = await window.electronAPI.openWhisperModelPicker();
		if (!result.success || !result.path) return;
		setWhisperModelPath(result.path);
		toast.success(te("whisperModelSelected", "Whisper model selected"));
	}, [setWhisperModelPath, te]);

	const handleDeleteWhisperSmallModel = useCallback(async () => {
		if (
			modelOperationRef.current ||
			captionGenerationInFlightRef.current ||
			isGeneratingCaptions ||
			whisperModelDownloadStatus === "downloading"
		)
			return;
		modelOperationRef.current = true;
		setModelOperationActive(true);
		try {
			const result = await window.electronAPI.deleteCaptionModel(captionModelId);
			if (!result.success) throw new Error(result.error ?? "Could not remove model.");
			if (selectedModelRef.current !== captionModelId) return;
			setWhisperModelPath(null);
			setDownloadedWhisperModelPath(null);
			setWhisperModelDownloadStatus("idle");
			setWhisperModelDownloadProgress(0);
			toast.success(te("captionModelDeleted", "Caption model removed"));
		} catch (error) {
			toast.error(te("captionModelDeleteFailed", "Could not remove caption model"), {
				description: getErrorMessage(error),
			});
		} finally {
			modelOperationRef.current = false;
			setModelOperationActive(false);
		}
	}, [
		captionModelId,
		isGeneratingCaptions,
		whisperModelDownloadStatus,
		te,
		setDownloadedWhisperModelPath,
		setWhisperModelDownloadProgress,
		setWhisperModelDownloadStatus,
		setWhisperModelPath,
	]);

	const generate = useCallback(
		async (
			isCurrent?: () => boolean,
			commitTranscription?: CommitTranscription,
		): Promise<"completed" | "stale" | "no_speech" | undefined> => {
			if (
				captionGenerationInFlightRef.current ||
				modelOperationRef.current ||
				isGeneratingCaptions
			)
				return;
			captionGenerationInFlightRef.current = true;
			setIsGeneratingCaptions(true);
			try {
				const sourceAtStart = resolveAutoCaptionSourcePath(activeSourceRef.current);
				let sourcePath = resolveAutoCaptionSourcePath({ videoSourcePath, videoPath });
				if (!sourcePath && !isCurrent) {
					const sessionResult = await window.electronAPI.getCurrentRecordingSession?.();
					const currentVideoResult = await window.electronAPI.getCurrentVideoPath();
					sourcePath = resolveAutoCaptionSourcePath({
						recordingSessionVideoPath:
							sessionResult?.success && sessionResult.session?.videoPath
								? sessionResult.session.videoPath
								: null,
						currentVideoPath: currentVideoResult.success
							? (currentVideoResult.path ?? null)
							: null,
					});
				}
				if (!sourcePath) {
					toast.error(
						te("noSourceVideo", "No source video is loaded"),
						captionFailureToast,
					);
					return;
				}
				let managedModelPath = downloadedWhisperModelPath;
				if (!managedModelPath || whisperModelDownloadStatus !== "downloaded") {
					if (isCurrent) return;
					managedModelPath = await downloadSelectedModel();
					if (!managedModelPath) return;
				}
				// A first-use download can take minutes. Keep its original recording
				// selected before syncing sources or starting transcription.
				if (resolveAutoCaptionSourcePath(activeSourceRef.current) !== sourceAtStart) {
					toast.info(
						te(
							"captionSourceChanged",
							"Recording changed; generated captions were not applied.",
						),
					);
					return;
				}
				// Refreshing an unchanged session revokes active companion-audio URLs.
				if (sourcePath !== videoSourcePath) {
					await syncActiveVideoSource(sourcePath, webcamSourcePath);
					setVideoSourcePath(sourcePath);
					setVideoPath(await resolveVideoUrl(sourcePath));
				}
				const result = await window.electronAPI.generateAutoCaptions({
					videoPath: sourcePath,
					captionModelId,
					engine: getCaptionModel(captionModelId).engine,
					...(getCaptionModel(captionModelId).engine === "parakeet"
						? { parakeetModelPath: managedModelPath }
						: {
								whisperModelPath: managedModelPath,
								whisperExecutablePath: whisperExecutablePath ?? undefined,
							}),
					language: "auto",
				});
				if (isCurrent && !isCurrent()) return "stale";
				if (resolveAutoCaptionSourcePath(activeSourceRef.current) !== sourcePath) {
					toast.info(
						te(
							"captionSourceChanged",
							"Recording changed; generated captions were not applied.",
						),
					);
					return;
				}
				if (!result.success || !result.cues) {
					const errorMessage = result.error
						? getErrorMessage(result.error)
						: result.message;
					toast.error(te("captionsFailed", "Failed to generate captions"), {
						...captionFailureToast,
						description: errorMessage,
					});
					return;
				}
				if (isCurrent && !result.cues.length) return "no_speech";
				const cues = result.cues;
				const apply = () => {
					if (isCurrent && !isCurrent()) return false;
					toast.dismiss(captionFailureToast.id);
					setAutoCaptions(cues);
					if (cues.length > 0) {
						setAutoCaptionSettings((current) => ({ ...current, enabled: true }));
					}

					return true;
				};
				if (!(commitTranscription ? await commitTranscription(apply) : apply()))
					return "stale";
				toast.success(
					te("captionsGenerated", "Captions generated: {{count}}", {
						count: result.cues.length,
					}),
				);
				return "completed";
			} catch (error) {
				toast.error(te("captionsFailed", "Failed to generate captions"), {
					...captionFailureToast,
					description: getErrorMessage(error),
				});
			} finally {
				captionGenerationInFlightRef.current = false;
				setIsGeneratingCaptions(false);
			}
		},
		[
			te,
			downloadSelectedModel,
			captionModelId,
			whisperExecutablePath,
			isGeneratingCaptions,
			setAutoCaptionSettings,
			setAutoCaptions,
			setIsGeneratingCaptions,
			setVideoPath,
			setVideoSourcePath,
			syncActiveVideoSource,
			videoPath,
			videoSourcePath,
			webcamSourcePath,
			downloadedWhisperModelPath,
			whisperModelDownloadStatus,
		],
	);

	const handleGenerateAutoCaptions = useCallback(async () => {
		await generate();
	}, [generate]);

	// Generation may outlive a tool request. Keep job state in this editor, and
	// discard results if another project or revision became current meanwhile.
	const agentJob = useRef<{
		source: string;
		projectPath: string | null;
		status: "running" | "completed" | "failed" | "stale" | "no_speech";
	} | null>(null);
	const modelInstalled = Boolean(
		downloadedWhisperModelPath && whisperModelDownloadStatus === "downloaded",
	);
	const getTranscriptionStatus = () => {
		const job = agentJob.current;
		return {
			model: captionModelId,
			modelInstalled,
			status:
				job && job.source === videoSourcePath && job.projectPath === projectPath
					? job.status
					: "idle",
		};
	};
	const startAgentTranscription = (
		isCurrent: () => boolean,
		commitTranscription?: CommitTranscription,
	) => {
		if (
			captionGenerationInFlightRef.current ||
			modelOperationRef.current ||
			isGeneratingCaptions
		)
			return { error: "Caption generation or model management is already in progress." };
		if (!videoSourcePath) return { error: "Wait for a local source video." };
		if (!modelInstalled)
			return { error: "Install the selected local speech model in Recordly first." };
		agentJob.current = { projectPath, source: videoSourcePath, status: "running" };
		const job = agentJob.current;
		void generate(() => agentJob.current === job && isCurrent(), commitTranscription).then(
			(status) => {
				job.status = status ?? "failed";
			},
			() => {
				job.status = "failed";
			},
		);
		return getTranscriptionStatus();
	};

	const handleSaveAutoCaptionEdit = useCallback(
		(target: CaptionEditTarget, text: string) => {
			setAutoCaptions((captions) => updateCaptionCuesForEditedTarget(captions, target, text));
			toast.success(t("settings.captions.editSaved", "Caption updated"));
		},
		[setAutoCaptions, t],
	);

	return {
		captionModelId,
		captionModelLoading: captionModelLoading || modelOperationActive,
		handleCaptionModelChange,
		handlePickWhisperExecutable,
		handleDownloadWhisperSmallModel,
		handlePickWhisperModel,
		handleDeleteWhisperSmallModel,
		handleGenerateAutoCaptions,
		getTranscriptionStatus,
		captureTranscriptionReset: () => {
			const previous = agentJob.current;
			return () => {
				if (agentJob.current === previous) agentJob.current = null;
			};
		},
		startAgentTranscription,
		handleSaveAutoCaptionEdit,
	};
}
