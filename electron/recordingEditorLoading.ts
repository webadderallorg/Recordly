type LoadingResult = { error?: string; videoPath?: string };

/** Let a new editor paint its skeleton before recording persistence finishes. */
export function createRecordingEditorLoading() {
	let pending: {
		owner: number;
		blocked?: boolean;
		videoPath?: string;
		promise: Promise<LoadingResult>;
		resolve: (result: LoadingResult) => void;
	} | null = null;
	let result: LoadingResult = {};
	return {
		get handoffBlocked() {
			return pending?.blocked === true;
		},
		get active() {
			return pending !== null;
		},
		begin(owner: number) {
			if (pending) return false;
			result = {};
			let resolve!: (result: LoadingResult) => void;
			const promise = new Promise<LoadingResult>((done) => {
				resolve = done;
			});
			pending = { owner, promise, resolve };
			return true;
		},
		blockHandoff(owner: number) {
			if (pending?.owner === owner) pending.blocked = true;
		},
		stageBlockedRecording(owner: number, videoPath: string) {
			if (!pending?.blocked || pending.owner !== owner) return false;
			pending.videoPath = videoPath;
			return true;
		},
		wait() {
			return pending?.promise ?? Promise.resolve(result);
		},
		finish(owner: number, error?: string) {
			if (!pending || pending.owner !== owner) return false;
			result = error ? { error } : {};
			pending.resolve(
				pending.videoPath && !error ? { videoPath: pending.videoPath } : result,
			);
			pending = null;
			return true;
		},
		clearError() {
			result = {};
		},
	};
}

export const recordingEditorLoading = createRecordingEditorLoading();
