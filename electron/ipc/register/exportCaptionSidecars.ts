import fs from "node:fs/promises";
import path from "node:path";

import {
	type CaptionSidecarCue,
	serializeSrt,
	serializeVtt,
} from "../../../src/shared/captionSidecars";
export { type CaptionSidecarCue, serializeSrt, serializeVtt };

export type CaptionSidecarPayload = {
	format: "srt" | "vtt" | "both";
	cues: CaptionSidecarCue[];
};

export type CaptionSidecarWriteResult = {
	wroteAny: boolean;
	error: string | null;
};

export function getCaptionSidecarExtensions(
	payload: Pick<CaptionSidecarPayload, "format"> | null,
): readonly ("srt" | "vtt")[] {
	if (!payload) return [];
	return payload.format === "both" ? ["srt", "vtt"] : [payload.format];
}

function normalizeCaptionSidecarCues(cues: unknown): CaptionSidecarCue[] {
	if (!Array.isArray(cues)) {
		return [];
	}

	return cues
		.filter((cue): cue is CaptionSidecarCue => {
			return (
				typeof cue === "object" &&
				cue !== null &&
				typeof cue.startMs === "number" &&
				typeof cue.endMs === "number" &&
				typeof cue.text === "string" &&
				Number.isFinite(cue.startMs) &&
				Number.isFinite(cue.endMs) &&
				cue.endMs > cue.startMs &&
				cue.text.trim().length > 0
			);
		})
		.map((cue) => ({
			startMs: cue.startMs,
			endMs: cue.endMs,
			text: cue.text.replace(/\r\n/g, "\n").trim(),
		}));
}

export function parseCaptionSidecarPayload(payload: unknown): CaptionSidecarPayload | null {
	if (typeof payload !== "object" || payload === null) {
		return null;
	}

	const candidate = payload as {
		format?: unknown;
		cues?: unknown;
	};

	const format =
		candidate.format === "srt" || candidate.format === "vtt" || candidate.format === "both"
			? candidate.format
			: null;
	if (!format) {
		return null;
	}

	const cues = normalizeCaptionSidecarCues(candidate.cues);
	if (cues.length === 0) {
		return null;
	}

	return { format, cues };
}

export async function writeCaptionSidecars(
	videoPath: string,
	payload: CaptionSidecarPayload | null,
) {
	if (!payload) {
		return;
	}

	const parsed = path.parse(videoPath);
	const basePath = path.join(parsed.dir, parsed.name);
	const writes: Promise<void>[] = [];

	if (payload.format === "srt" || payload.format === "both") {
		writes.push(
			fs.writeFile(`${basePath}.srt`, serializeSrt(payload.cues), {
				encoding: "utf8",
				flag: "wx",
			}),
		);
	}

	if (payload.format === "vtt" || payload.format === "both") {
		writes.push(
			fs.writeFile(`${basePath}.vtt`, serializeVtt(payload.cues), {
				encoding: "utf8",
				flag: "wx",
			}),
		);
	}
	// One failed format must not prevent saving another requested format.
	const results = await Promise.allSettled(writes);
	const failure = results.find((result) => result.status === "rejected");
	if (failure) throw failure.reason;
}

export async function writeCaptionSidecarsBestEffort(
	videoPath: string,
	payload: CaptionSidecarPayload | null,
): Promise<CaptionSidecarWriteResult> {
	if (!payload) {
		return { wroteAny: false, error: null };
	}

	try {
		await writeCaptionSidecars(videoPath, payload);
		return { wroteAny: true, error: null };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.warn("[export] Failed to write caption sidecars:", {
			videoPath,
			message,
		});
		return { wroteAny: false, error: message };
	}
}

export function withCaptionSidecarMessage(
	baseMessage: string,
	captionSidecarResult: CaptionSidecarWriteResult,
) {
	if (!captionSidecarResult.error) {
		return baseMessage;
	}

	return `${baseMessage} Captions could not be saved alongside the video.`;
}
