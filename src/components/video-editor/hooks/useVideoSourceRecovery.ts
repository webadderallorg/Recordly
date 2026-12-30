import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { beginAppOperation } from "@/lib/feedback/diagnostics";
import { recordPreviewRecovery } from "@/lib/feedback/previewDiagnostics";
import { errorSourceName } from "../project/projectLoadError";
import { resolveVideoUrl } from "../projectPersistence";
import type { useProjectState } from "../state/useProjectState";
import type { VideoPlaybackProps, VideoSourceFailure } from "../videoPlayback/playbackTypes";

type RecoveryAttempt = {
	source: string | null;
	attempted: boolean;
	pendingVideoPath: string | null;
};

/** Refresh the permission-checked source URL once when the browser rejects the media. */
export function useVideoSourceRecovery(
	project: ReturnType<typeof useProjectState>,
	remount: () => void,
) {
	const attempt = useMemo<RecoveryAttempt>(
		() => ({ source: project.videoSourcePath, attempted: false, pendingVideoPath: null }),
		[project.videoSourcePath],
	);
	const latest = useRef({ project, attempt });
	useLayoutEffect(() => {
		latest.current = { project, attempt };
	}, [project, attempt]);
	useLayoutEffect(
		() => () => {
			attempt.pendingVideoPath = null;
		},
		[attempt],
	);
	const [reportedFailure, setReportedFailure] = useState<{
		attempt: RecoveryAttempt;
		message: string;
		kind: VideoSourceFailure["kind"];
	} | null>(null);
	const handlePreviewError = useCallback<VideoPlaybackProps["onError"]>(
		(message, failure) => {
			const { project: current, attempt } = latest.current;
			const { source } = attempt;
			const showError = () => {
				const details = source ? `${message} — ${errorSourceName(source)}` : message;
				setReportedFailure(
					failure ? { attempt, message: details, kind: failure.kind } : null,
				);
				current.setError(details);
			};
			if (!failure) {
				showError();
				return;
			}
			if (
				current.videoPath !== failure.videoPath ||
				attempt.pendingVideoPath === failure.videoPath
			)
				return;
			if (!source || attempt.attempted) {
				showError();
				return;
			}

			attempt.attempted = true;
			attempt.pendingVideoPath = failure.videoPath;
			recordPreviewRecovery(failure.diagnosticId, "refreshing");
			const operation = beginAppOperation("editor.preview-url-refresh");
			operation.step("resolve-source");
			const complete = (applyResult: () => void) => {
				const active = latest.current;
				const isCurrent =
					attempt.pendingVideoPath === failure.videoPath &&
					active.attempt === attempt &&
					active.project.videoPath === failure.videoPath &&
					active.project.error === current.error;
				attempt.pendingVideoPath = null;
				if (isCurrent) applyResult();
				else {
					recordPreviewRecovery(failure.diagnosticId, "cancelled");
					operation.finish("cancelled");
				}
			};
			void resolveVideoUrl(source).then(
				(url) =>
					complete(() => {
						const refreshStatus =
							url === failure.videoPath ? "same-url" : "changed-url";
						recordPreviewRecovery(failure.diagnosticId, refreshStatus);
						operation.step(refreshStatus);
						current.setVideoPath(url);
						remount();
						operation.finish("succeeded");
					}),
				() =>
					complete(() => {
						recordPreviewRecovery(failure.diagnosticId, "refresh-failed");
						operation.finish("failed");
						showError();
					}),
			);
		},
		[remount],
	);
	const mediaFailureKind =
		reportedFailure?.attempt === attempt && reportedFailure.message === project.error
			? reportedFailure.kind
			: undefined;
	return { handlePreviewError, mediaFailureKind };
}
