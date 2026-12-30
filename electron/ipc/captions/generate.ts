import { execFile, spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import type { CaptionModelId } from "../../../src/shared/captionModels";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { getBundledWhisperExecutableCandidates } from "../paths/binaries";
import { resolveRecordingSession } from "../project/session";
import { resolveRegularAudioSidecar } from "../recording/audioSidecar";
import {
	getCompanionAudioStartDelayMs,
	getUsableCompanionAudioCandidates,
} from "../recording/diagnostics";
import { isLibrarySequenceSource } from "../recording/sequenceSource";
import { recordAppProcessDiagnostic } from "../register/exportDiagnostics";
import type { CaptionCuePayload } from "../types";
import { normalizeVideoSourcePath } from "../utils";
import { type CaptionAudioCandidate, getCaptionCompanionAudioCandidates } from "./audioCandidates";
import { resolveInstalledCaptionModel } from "./captionModels";
import { mergeCaptionSources } from "./mergeSources";
import { readWhisperCaptionOutput } from "./output";
import { transcribeParakeetAudio } from "./parakeet";
import { getParakeetModelStatus } from "./parakeetModel";
import { buildCaptionTextFromWords, shouldRetryWhisperWithoutJson } from "./parser";
import { isMissingWindowsWhisperRuntimeDependency } from "./runtimeErrors";
import { segmentCuesIntoPhrases } from "./segment";
import {
	intersectSilences,
	parseSilenceIntervals,
	SILENCE_DETECT_MIN_S,
	SILENCE_NOISE_DB,
	type SilenceInterval,
} from "./silence";

const execFileAsync = promisify(execFile);
const CAPTION_PCM_SAMPLE_RATE = 16_000;

class NoCaptionAudioError extends Error {}
class CaptionAudioExtractionError extends Error {}

const audioFailureMessages = {
	"source-unreadable": "Recordly could not read a source file for captions.",
	"ffmpeg-unavailable": "Recordly could not start FFmpeg to prepare audio for captions.",
	"extraction-timeout": "Preparing audio for captions timed out.",
	"extraction-failed": "Recordly could not extract audio from the source files for captions.",
} as const;
const captionSystemErrors = new Set([
	"EACCES",
	"EBUSY",
	"EIO",
	"ENOENT",
	"ENOSPC",
	"EPERM",
	"ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
]);

function captionAudioFailure(label: string, readingSource: boolean, error: unknown) {
	const source =
		label === "recording" ||
		label === "microphone audio sidecar" ||
		label === "system audio sidecar" ||
		label === "linked webcam recording"
			? label
			: "other";
	const failure = error as {
		code?: string | number;
		killed?: boolean;
		stderr?: string;
	} | null;
	const code = failure?.code;
	const stderr = typeof failure?.stderr === "string" ? failure.stderr.slice(-16_384) : "";
	let reason: keyof typeof audioFailureMessages | "no-audio-stream";
	if (readingSource) reason = "source-unreadable";
	else if (code === "ENOENT" || code === "EACCES" || code === "EPERM")
		reason = "ffmpeg-unavailable";
	else if (code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && failure?.killed === true)
		reason = "extraction-timeout";
	else if (/^Stream map '(?:0:a:\d+)?' matches no streams\.?\r?$/m.test(stderr))
		reason = "no-audio-stream";
	else reason = "extraction-failed";
	return {
		source,
		reason,
		code:
			typeof code === "number" && Number.isSafeInteger(code)
				? code
				: typeof code === "string" && captionSystemErrors.has(code)
					? code
					: undefined,
	};
}

export interface AutoCaptionGenerationOptions {
	captionModelId?: CaptionModelId;
	videoPath: string;
	engine?: "parakeet" | "whisper";
	parakeetModelPath?: string;
	whisperExecutablePath?: string;
	whisperModelPath?: string;
	language?: string;
}

async function executeWhisper(whisperExecutablePath: string, args: string[], timeout: number) {
	try {
		await execFileAsync(whisperExecutablePath, args, {
			timeout,
			maxBuffer: 20 * 1024 * 1024,
		});
	} catch (error) {
		if (isMissingWindowsWhisperRuntimeDependency(error)) {
			throw new Error(
				"Whisper could not start because the Microsoft Visual C++ x64 Redistributable is missing. Install it from https://aka.ms/vc14/vc_redist.x64.exe, then restart Recordly.",
			);
		}
		throw error;
	}
}

export async function ensureReadableFile(filePath: string, options?: { executable?: boolean }) {
	await fs.access(filePath, fsConstants.R_OK);
	if (options?.executable) {
		try {
			await fs.access(filePath, fsConstants.X_OK);
		} catch {
			throw new Error("The selected Whisper executable is not marked as executable.");
		}
	}
}

export async function isExecutableFile(filePath: string) {
	try {
		await fs.access(filePath, fsConstants.R_OK | fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export async function resolveWhisperExecutablePath(preferredPath?: string | null) {
	const candidatePaths = [
		preferredPath?.trim() || null,
		...getBundledWhisperExecutableCandidates(),
		process.env["WHISPER_CPP_PATH"]?.trim() || null,
		process.platform === "darwin" ? "/opt/homebrew/bin/whisper-cli" : null,
		process.platform === "darwin" ? "/usr/local/bin/whisper-cli" : null,
		process.platform === "darwin" ? "/opt/homebrew/bin/whisper-cpp" : null,
		process.platform === "darwin" ? "/usr/local/bin/whisper-cpp" : null,
	].filter((value): value is string => Boolean(value));

	for (const candidate of candidatePaths) {
		const normalized = path.resolve(candidate);
		if (await isExecutableFile(normalized)) {
			return normalized;
		}
	}

	const pathCommand = process.platform === "win32" ? "where" : "which";
	const binaryNames =
		process.platform === "win32"
			? ["whisper-cli.exe", "whisper.exe", "main.exe"]
			: ["whisper-cli", "whisper-cpp", "whisper", "main"];

	for (const binaryName of binaryNames) {
		const result = spawnSync(pathCommand, [binaryName], { encoding: "utf-8" });
		if (result.status === 0) {
			const resolvedPath = result.stdout
				.split(/\r?\n/)
				.map((line) => line.trim())
				.find(Boolean);

			if (resolvedPath && (await isExecutableFile(resolvedPath))) {
				return resolvedPath;
			}
		}
	}

	throw new Error(
		`No Whisper runtime was found for ${process.platform}/${process.arch}. ` +
			"This Recordly build is missing its bundled caption runtime. Reinstall or update Recordly, or select a whisper-cli executable in Caption settings.",
	);
}

export async function resolveCaptionAudioCandidates(videoPath: string) {
	const candidates: CaptionAudioCandidate[] = [];
	const seenPaths = new Set<string>();

	const pushCandidate = (
		candidatePath: string | null | undefined,
		label: string,
		metadata?: Pick<CaptionAudioCandidate, "offsetMs" | "inlineCopy">,
	) => {
		const normalizedCandidatePath = normalizeVideoSourcePath(candidatePath);
		if (!normalizedCandidatePath || seenPaths.has(normalizedCandidatePath)) {
			return;
		}

		seenPaths.add(normalizedCandidatePath);
		candidates.push({ path: normalizedCandidatePath, label, ...metadata });
	};

	const companionAudio = await getUsableCompanionAudioCandidates(videoPath);
	const companions = getCaptionCompanionAudioCandidates(companionAudio);
	for (const candidate of companions.filter(
		(candidate) => candidate.label === "microphone audio sidecar",
	)) {
		pushCandidate(candidate.path, candidate.label);
	}
	// ScreenCaptureKit writes system audio to both stream zero and the
	// system sidecar. Prefer the sidecar, as transcription does. A lone mic
	// sidecar is ambiguous: legacy mic-only copy or a missing system sidecar.
	const sequence = isLibrarySequenceSource(videoPath);
	const nativeSystem = companionAudio.find(
		(c) =>
			!sequence &&
			c.platform === "mac" &&
			c.systemPath.endsWith(".system.m4a") &&
			c.usablePaths.includes(c.systemPath),
	);
	if (nativeSystem) pushCandidate(nativeSystem.systemPath, "system audio sidecar");
	// Appends embed a mix. Only discard it when both lossless stems are present.
	const sequenceMix =
		sequence &&
		companionAudio.some(
			(c) => c.usablePaths.includes(c.micPath) && c.usablePaths.includes(c.systemPath),
		);
	let inlineCopy: CaptionAudioCandidate["inlineCopy"];
	if (sequenceMix) inlineCopy = "mix";
	else if (nativeSystem) inlineCopy = "system";
	pushCandidate(videoPath, "recording", { inlineCopy });
	for (const candidate of companions) {
		pushCandidate(candidate.path, candidate.label);
	}

	const requestedRecordingSession = await resolveRecordingSession(videoPath);
	pushCandidate(requestedRecordingSession?.webcamPath, "linked webcam recording", {
		offsetMs: requestedRecordingSession?.timeOffsetMs,
	});

	return candidates;
}

export async function extractCaptionAudioSource(options: {
	videoPath: string;
	ffmpegPath: string;
	wavPath: string;
	candidates?: CaptionAudioCandidate[];
}) {
	const candidates =
		options.candidates ?? (await resolveCaptionAudioCandidates(options.videoPath));
	const failures: Array<ReturnType<typeof captionAudioFailure>> = [];
	const logFailedCandidates = (outcome: "recovered" | "failed") => {
		if (!failures.length) return;
		void recordAppProcessDiagnostic(
			"warn",
			`[caption-audio] ${JSON.stringify({ outcome, failures: failures.slice(0, 8) })}`,
		);
	};

	for (const candidate of candidates) {
		let readingSource = true;
		try {
			await ensureReadableFile(candidate.path);
			const delayMs = candidate.label.endsWith("audio sidecar")
				? ((await getCompanionAudioStartDelayMs(candidate.path)) ?? 0)
				: 0;
			readingSource = false;
			await execFileAsync(
				options.ffmpegPath,
				[
					"-y",
					"-i",
					candidate.path,
					"-map",
					"0:a:0",
					"-vn",
					...(delayMs > 0 ? ["-af", `adelay=${delayMs}:all=1`] : []),
					"-ac",
					"1",
					"-ar",
					String(CAPTION_PCM_SAMPLE_RATE),
					"-c:a",
					"pcm_s16le",
					options.wavPath,
				],
				{ timeout: 5 * 60 * 1000, maxBuffer: 20 * 1024 * 1024 },
			);
			logFailedCandidates("recovered");
			return candidate;
		} catch (error) {
			failures.push(captionAudioFailure(candidate.label, readingSource, error));
		}
	}

	logFailedCandidates("failed");
	const failureReason = failures
		.map(({ reason }) => reason)
		.find((reason) => reason !== "no-audio-stream");
	if (failureReason) throw new CaptionAudioExtractionError(audioFailureMessages[failureReason]);

	throw new NoCaptionAudioError(
		"No audio was found to transcribe in the saved recording file. Captions need an audio track. If this recording should have contained sound, the recording was saved without an audio stream.",
	);
}

export async function detectSilenceIntervals(options: {
	ffmpegPath: string;
	wavPath: string;
	streamIndex?: number;
	delayMs?: number;
	signal?: AbortSignal;
}): Promise<SilenceInterval[]> {
	// ffmpeg writes silencedetect results to stderr; the null muxer just runs the filter.
	const { stderr } = await execFileAsync(
		options.ffmpegPath,
		[
			"-hide_banner",
			"-nostats",
			"-i",
			options.wavPath,
			...(options.streamIndex === undefined ? [] : ["-map", `0:a:${options.streamIndex}`]),
			"-af",
			[
				(options.delayMs ?? 0) > 0 ? `adelay=${options.delayMs}:all=1` : "",
				`silencedetect=noise=${SILENCE_NOISE_DB}dB:d=${SILENCE_DETECT_MIN_S}`,
			]
				.filter(Boolean)
				.join(","),
			"-f",
			"null",
			"-",
		],
		{ timeout: 5 * 60 * 1000, maxBuffer: 20 * 1024 * 1024, signal: options.signal },
	);

	return parseSilenceIntervals(stderr ?? "");
}

/** Silence intervals for a recording's audio, without running transcription. */
export async function detectRecordingSilenceIntervals(
	videoPath: string,
	approveMedia: (file: string) => Promise<string | null>,
	protectOtherTracks = false,
	signal?: AbortSignal,
): Promise<SilenceInterval[]> {
	const source = normalizeVideoSourcePath(videoPath);
	const normalizedVideoPath = source && (await approveMedia(source));
	if (!normalizedVideoPath) {
		throw new Error("Missing source video path.");
	}
	const ffmpegPath = await getFfmpegBinaryPath();
	const candidates = await resolveCaptionAudioCandidates(normalizedVideoPath);
	// Resolve all inputs before decoding anything. A manifest or symlink cannot
	// expand the scan to media outside this approved recording's directory.
	for (const candidate of candidates) {
		const approved =
			(await approveMedia(candidate.path)) ??
			(candidate.label.endsWith("audio sidecar")
				? await resolveRegularAudioSidecar(normalizedVideoPath, candidate.path)
				: null);
		if (!approved || path.dirname(approved) !== path.dirname(normalizedVideoPath))
			throw new Error("Recording audio path not approved.");
		candidate.path = approved;
	}
	let common: SilenceInterval[] | undefined;
	let foundPrimary = false;
	for (const candidate of candidates) {
		await ensureReadableFile(candidate.path);
		const sidecar = candidate.label.endsWith("audio sidecar");
		const delayMs = sidecar ? ((await getCompanionAudioStartDelayMs(candidate.path)) ?? 0) : 0;
		// Use one detector per audio stream. Mixing down first can hide speech
		// through channel cancellation, and transcription's fallback skips tracks.
		// Only stream zero is the known inline copy. Keep independent streams,
		// including additional embedded tracks, in the protection check.
		const firstStream = protectOtherTracks && candidate.inlineCopy ? 1 : 0;
		for (let streamIndex = firstStream; ; streamIndex++) {
			try {
				signal?.throwIfAborted();
				const detected = await detectSilenceIntervals({
					signal,
					ffmpegPath,
					wavPath: candidate.path,
					streamIndex,
					delayMs,
				});
				// Filler edits target the first available stream (microphone first).
				// Require silence on every other stream, even if transcription failed.
				if (protectOtherTracks && !foundPrimary) {
					foundPrimary = true;
					continue;
				}
				// Playback reads webcam time at primary time minus its offset.
				const offset = candidate.offsetMs ?? 0;
				const intervals =
					offset === 0
						? detected
						: detected
								.map((span) => ({
									startMs: Math.max(0, span.startMs + offset),
									endMs: span.endMs + offset,
								}))
								.filter((span) => span.endMs > span.startMs);
				common = common === undefined ? intervals : intersectSilences(common, intervals);
				if (common.length === 0) return [];
			} catch (error) {
				// Video-only containers are valid. A missing sidecar stream or a decode
				// failure must abort the analysis rather than authorize destructive cuts.
				if (
					(streamIndex > 0 || !sidecar) &&
					captionAudioFailure(candidate.label, false, error).reason === "no-audio-stream"
				)
					break;
				throw error;
			}
		}
	}
	if (foundPrimary && !common) return [{ startMs: 0, endMs: Number.POSITIVE_INFINITY }];
	if (!common) throw new NoCaptionAudioError("No audio was found in the recording.");
	return common;
}

// Segment against the unmodified WAV first, then align linked webcam audio
// with the recording clock used by silence detection and filler cuts.
function alignCaptionCues(cues: CaptionCuePayload[], offsetMs = 0): CaptionCuePayload[] {
	if (!offsetMs) return cues;
	const shift = <T extends { startMs: number; endMs: number }>(span: T) => ({
		...span,
		startMs: Math.max(0, span.startMs + offsetMs),
		endMs: span.endMs + offsetMs,
	});
	return cues.flatMap((cue) => {
		const shifted = shift(cue);
		if (shifted.endMs <= shifted.startMs) return [];
		if (!cue.words?.length) return [shifted];
		const words = cue.words.map(shift).filter((word) => word.endMs > word.startMs);
		if (!words.length) return [];
		return [
			{
				...shifted,
				words,
				text:
					words.length === cue.words.length ? cue.text : buildCaptionTextFromWords(words),
			},
		];
	});
}

async function generateCaptionsForSource(
	options: AutoCaptionGenerationOptions & {
		candidates: CaptionAudioCandidate[];
	},
) {
	const ffmpegPath = await getFfmpegBinaryPath();
	const normalizedVideoPath = normalizeVideoSourcePath(options.videoPath);
	if (!normalizedVideoPath) {
		throw new Error("Missing source video path.");
	}

	// Managed model IDs resolve only verified installations. Legacy callers retain
	// their explicit runtime/model paths for backwards compatibility.
	const selectedModel = options.captionModelId
		? await resolveInstalledCaptionModel(options.captionModelId)
		: null;
	const useParakeet = selectedModel
		? selectedModel.engine === "parakeet"
		: options.engine === "parakeet" ||
			(options.engine !== "whisper" && !options.whisperModelPath);
	const modelStatus = useParakeet ? await getParakeetModelStatus() : null;
	const parakeetModelPath = selectedModel?.path ?? options.parakeetModelPath ?? modelStatus?.path;
	if (useParakeet && !parakeetModelPath)
		throw new Error("Download the Parakeet model in Caption settings first.");
	const whisperExecutablePath = useParakeet
		? null
		: await resolveWhisperExecutablePath(options.whisperExecutablePath);
	const whisperModelPath =
		selectedModel?.path ??
		(options.whisperModelPath ? path.resolve(options.whisperModelPath) : null);
	if (!useParakeet) {
		if (!whisperModelPath || !whisperExecutablePath)
			throw new Error("Select a Whisper model first.");
		await ensureReadableFile(whisperExecutablePath, { executable: true });
		await ensureReadableFile(whisperModelPath);
	}

	const tempBase = path.join(
		app.getPath("temp"),
		`recordly-captions-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
	);
	const wavPath = `${tempBase}.wav`;
	const outputBase = `${tempBase}-whisper`;
	const srtPath = `${outputBase}.srt`;
	const jsonPath = `${outputBase}.json`;

	try {
		const audioSource = await extractCaptionAudioSource({
			videoPath: normalizedVideoPath,
			ffmpegPath,
			wavPath,
			candidates: options.candidates,
		});

		let cues;
		if (useParakeet) {
			cues = await transcribeParakeetAudio(wavPath, parakeetModelPath!);
		} else {
			const language =
				options.language && options.language.trim() ? options.language.trim() : "auto";
			const whisperBaseArgs = [
				"-m",
				whisperModelPath!,
				"-f",
				wavPath,
				"-osrt",
				"-of",
				outputBase,
				"-l",
				language,
				"-np",
				// Do not carry a hallucinated phrase through later decoding windows.
				"-mc",
				"0",
			];

			// FFmpeg extracts mono 16-bit PCM. Estimating from file size includes any
			// extra WAV metadata and gives slower systems three times the audio duration.
			const { size } = await fs.stat(wavPath);
			const audioDurationMs = ((size - 44) * 1000) / (CAPTION_PCM_SAMPLE_RATE * 2);
			const whisperTimeout = Math.min(
				0x7fff_ffff,
				Math.max(30 * 60_000, Math.ceil(audioDurationMs * 3)),
			);
			let jsonEnabled = true;
			try {
				await executeWhisper(
					whisperExecutablePath!,
					[...whisperBaseArgs, "-ojf"],
					whisperTimeout,
				);
			} catch (error) {
				if (!shouldRetryWhisperWithoutJson(error)) {
					throw error;
				}

				jsonEnabled = false;
				console.warn(
					"[auto-captions] Whisper runtime does not support JSON full output, retrying with SRT only:",
					error,
				);
				await executeWhisper(whisperExecutablePath!, whisperBaseArgs, whisperTimeout);
			}

			cues = await readWhisperCaptionOutput(outputBase, jsonEnabled);
		}

		// Whisper cues run sentences together and don't break on pauses. Re-segment them
		// into one caption per sentence/phrase using Whisper's own word stream (punctuation
		// + pauses), backed by ground-truth acoustic silence (ffmpeg `silencedetect`).
		// Optional acoustic detection must not erase timing-based phrase boundaries.
		let cuesToReturn = cues;
		try {
			const silences = await detectSilenceIntervals({ ffmpegPath, wavPath });
			// An empty result is a valid resegmentation (e.g. every transcribed word fell
			// inside a long detected silence and was dropped as a hallucination), so take it
			// as-is. Only a thrown exception should use timing-only segmentation.
			cuesToReturn = segmentCuesIntoPhrases(cues, silences);
		} catch (error) {
			try {
				cuesToReturn = segmentCuesIntoPhrases(cues, []);
			} catch {
				// Keep the transcript if segmentation itself is unavailable too.
			}
			console.warn(
				"[auto-captions] Silence-aware re-segmentation failed, keeping available phrase boundaries:",
				error,
			);
		}

		return {
			cues: alignCaptionCues(cuesToReturn, audioSource.offsetMs),
			audioSourceLabel: audioSource.label,
		};
	} finally {
		await Promise.allSettled([
			fs.rm(wavPath, { force: true }),
			fs.rm(srtPath, { force: true }),
			fs.rm(jsonPath, { force: true }),
		]);
	}
}

export async function generateAutoCaptionsFromVideo(options: AutoCaptionGenerationOptions) {
	const candidates = await resolveCaptionAudioCandidates(options.videoPath);
	const microphone = candidates.filter((source) => source.label === "microphone audio sidecar");
	const system = candidates.filter((source) => source.label === "system audio sidecar");
	const secondary = candidates.filter(
		(source) => !microphone.includes(source) && !system.includes(source),
	);
	if (microphone.length === 0) {
		return generateCaptionsForSource({
			...options,
			candidates: [...system, ...secondary],
		});
	}
	// Decode independently so simultaneous voices do not confuse recognition. The
	// sidecar replaces embedded system audio to avoid transcribing it twice.
	const transcribeTrack = async (sources: CaptionAudioCandidate[]) => {
		try {
			return (await generateCaptionsForSource({ ...options, candidates: sources })).cues;
		} catch (error) {
			if (
				error instanceof NoCaptionAudioError ||
				error instanceof CaptionAudioExtractionError
			)
				return error;
			throw error;
		}
	};
	const micCues = await transcribeTrack(microphone);
	// Keep the inline copy available for recovery, without marking a successful
	// mic transcript as overlapping itself.
	const otherSources = [
		...system,
		...secondary.filter((source) => micCues instanceof Error || source.inlineCopy !== "mix"),
	];
	let systemCues = await transcribeTrack(otherSources);
	let secondaryKind: "system" | "mix" = "system";
	if (systemCues instanceof Error && !(micCues instanceof Error)) {
		const mixes = secondary.filter((source) => source.inlineCopy === "mix");
		if (mixes.length) {
			systemCues = await transcribeTrack(mixes);
			secondaryKind = "mix";
		}
	}
	if (micCues instanceof Error && systemCues instanceof Error) {
		if (micCues instanceof CaptionAudioExtractionError) throw micCues;
		if (systemCues instanceof CaptionAudioExtractionError) throw systemCues;
		throw new NoCaptionAudioError("No audio could be extracted from the recording.");
	}
	return {
		cues: mergeCaptionSources(
			micCues instanceof Error ? [] : micCues,
			systemCues instanceof Error ? [] : systemCues,
			secondaryKind,
		),
		audioSourceLabel: "microphone and system audio",
	};
}
