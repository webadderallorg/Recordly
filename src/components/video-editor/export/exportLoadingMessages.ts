export type ExportLoadingMessage = string | readonly string[];

const UPDATER_LOADING_SEQUENCE = [
	"Updating Updater...",
	"Downloading Downloader...",
	"Debugging Debugger...",
] as const;
const UPDATER_MIN_EXPORT_DURATION_SECONDS = 5 * 60;

export const SENSIBLE_EXPORT_LOADING_MESSAGES: readonly ExportLoadingMessage[] = [
	"Preparing your video...",
	"Processing your recording...",
	"Working through the timeline...",
	"Rendering frames...",
	"Compositing layers...",
	"Applying backgrounds...",
	"Stitching segments together...",
	"Fine-tuning colors...",
	"Encoding video...",
	"Encoding audio...",
	"Mixing audio tracks...",
	"Syncing audio and video...",
	"Preserving image quality...",
	"Optimizing file size...",
	"Writing video data...",
	"Packaging the final file...",
	"Thanks for your patience...",
];

export const SILLY_EXPORT_LOADING_MESSAGES: readonly ExportLoadingMessage[] = [
	"Reticulating splines...",
	UPDATER_LOADING_SEQUENCE,
	"One mississippi, two mississippi...",
	"TODO: Insert elevator music",
];

export const EXPORT_LOADING_MESSAGES: readonly ExportLoadingMessage[] = [
	...SENSIBLE_EXPORT_LOADING_MESSAGES,
	...SILLY_EXPORT_LOADING_MESSAGES,
];

const SHORT_EXPORT_LOADING_MESSAGES = EXPORT_LOADING_MESSAGES.filter(
	(message) => message !== UPDATER_LOADING_SEQUENCE,
);

export function getExportLoadingMessages(durationSeconds: number | null) {
	return durationSeconds !== null && durationSeconds >= UPDATER_MIN_EXPORT_DURATION_SECONDS
		? EXPORT_LOADING_MESSAGES
		: SHORT_EXPORT_LOADING_MESSAGES;
}

export function shuffleExportLoadingMessages(messages: readonly ExportLoadingMessage[]) {
	const order = [...messages];
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[order[i], order[j]] = [order[j], order[i]];
	}
	return order.flat();
}
