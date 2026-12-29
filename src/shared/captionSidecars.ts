export type CaptionSidecarCue = {
	startMs: number;
	endMs: number;
	text: string;
};

function toSrtTimestamp(totalMs: number): string {
	const ms = Math.max(0, Math.round(totalMs));
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor((ms % 3_600_000) / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	const millis = ms % 1000;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function toVttTimestamp(totalMs: number): string {
	const ms = Math.max(0, Math.round(totalMs));
	const hours = Math.floor(ms / 3_600_000);
	const minutes = Math.floor((ms % 3_600_000) / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	const millis = ms % 1000;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function cueText(text: string) {
	return text
		.split(/\r\n?|\n/)
		.filter((line) => line.trim())
		.join("\n");
}

export function serializeSrt(cues: CaptionSidecarCue[]): string {
	return cues
		.map((cue, index) => {
			return `${index + 1}\n${toSrtTimestamp(cue.startMs)} --> ${toSrtTimestamp(cue.endMs)}\n${cueText(cue.text)}`;
		})
		.join("\n\n");
}

export function serializeVtt(cues: CaptionSidecarCue[]): string {
	const body = cues
		.map((cue) => {
			return `${toVttTimestamp(cue.startMs)} --> ${toVttTimestamp(cue.endMs)}\n${cueText(cue.text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}`;
		})
		.join("\n\n");
	return `WEBVTT\n\n${body}`;
}
