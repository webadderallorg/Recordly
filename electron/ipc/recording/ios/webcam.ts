import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { linkOrCopyExclusive } from "../../linkOrCopyExclusive";
import { finishWebmRecording } from "../webmDuration";
import { resolveIOSArtifact, type IOSSessionStorage } from "./storage";

interface PendingWebcam {
	storage: IOSSessionStorage;
	timeOffsetMs: number;
	saved: Promise<void>;
	release: () => void;
}

// The stream can outlive its renderer, the native helper, or both.
const pending = new Map<string, PendingWebcam>();

type WebcamSavedListener = (
	storage: IOSSessionStorage,
	saved: { webcamPath: string; timeOffsetMs: number },
) => Promise<void>;

let notifySaved: WebcamSavedListener | undefined;
export function onIOSWebcamSaved(listener: WebcamSavedListener) {
	notifySaved = listener;
	return () => {
		if (notifySaved === listener) notifySaved = undefined;
	};
}

export async function beginIOSWebcam(storage: IOSSessionStorage, timeOffsetMs: unknown) {
	const source = path.join(storage.directory, `ios-${storage.sessionId}-webcam.webm`);
	if (
		pending.has(source) ||
		typeof timeOffsetMs !== "number" ||
		!Number.isSafeInteger(Math.round(timeOffsetMs))
	)
		throw new Error("INVALID_REQUEST");
	let release!: () => void;
	const saved = new Promise<void>((resolve) => {
		release = resolve;
	});
	const offset = Math.round(timeOffsetMs);
	pending.set(source, { storage, timeOffsetMs: offset, saved, release });
	try {
		// Persist the clock before accepting any chunks. A forced quit can interrupt
		// WebM close, MP4 remux, or validation without losing the association.
		const file = await resolveIOSArtifact(storage, "webcam.json", true);
		await fs.writeFile(
			file,
			JSON.stringify({
				sessionId: storage.sessionId,
				fileName: path.basename(source),
				timeOffsetMs: offset,
				pending: true,
			}),
			{ flag: "wx", mode: 0o600, flush: true },
		);
		return source;
	} catch (error) {
		pending.delete(source);
		release();
		throw error;
	}
}

export async function settleIOSWebcam(
	source: string,
	output?: string,
	onFailure: "remove" | "recover" = "remove",
) {
	const claim = pending.get(source);
	if (!claim) return;
	const { storage, timeOffsetMs } = claim;
	try {
		if (!output) {
			// Close or validation may fail after writing usable media. Keep the
			// pending timing record so recovery can validate a copy of either format.
			if (onFailure === "recover") return;
			try {
				await fs.rm(await resolveIOSArtifact(storage, "webcam.json"), { force: true });
			} catch (error) {
				// Confirmed discard can remove the entire native session first.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
			return;
		}
		if (output !== source && output !== source.replace(/\.webm$/, ".mp4"))
			throw new Error("INVALID_ARTIFACT_NAME");
		const file = await resolveIOSArtifact(storage, "webcam.json");
		const temporary = path.join(storage.directory, `.webcam-${randomUUID()}.tmp`);
		try {
			await fs.writeFile(
				temporary,
				JSON.stringify({
					sessionId: storage.sessionId,
					fileName: path.basename(output),
					timeOffsetMs,
				}),
				{ flag: "wx", mode: 0o600, flush: true },
			);
			await fs.rename(temporary, file);
		} finally {
			await fs.rm(temporary, { force: true });
		}
		await notifySaved?.(storage, { webcamPath: output, timeOffsetMs });
	} finally {
		pending.delete(source);
		claim.release();
	}
}

export function pendingIOSWebcam(storage: IOSSessionStorage) {
	return pending.get(path.join(storage.directory, `ios-${storage.sessionId}-webcam.webm`))?.saved;
}

export function hasPendingIOSWebcams() {
	return pending.size > 0;
}

export async function waitForIOSWebcams(
	saves: Promise<void>[] = Array.from(pending.values(), (claim) => claim.saved),
	timeoutMs = 7000,
) {
	if (!saves.length) return true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			Promise.allSettled(saves).then(() => true),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(false), timeoutMs);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

// A library scan and editor reopen may request the same unfinished recording.
const remuxes = new Map<string, Promise<string>>();
function recoverWebcam(source: string) {
	const existing = remuxes.get(source);
	if (existing) return existing;
	const task = finishWebcamCopy(source).finally(() => remuxes.delete(source));
	remuxes.set(source, task);
	return task;
}

async function finishWebcamCopy(source: string) {
	const { getFfmpegBinaryPath } = await import("../../ffmpeg/binary");
	const { validateRecordedVideo } = await import("../diagnostics");
	const directory = path.dirname(source);
	// Ordinary finalization can rename or delete its input. Only give it a
	// private copy and publish the validated result without replacing any file.
	const scratch = await fs.mkdtemp(path.join(directory, ".webcam-recovery-"));
	try {
		const copy = path.join(scratch, path.basename(source));
		await fs.copyFile(source, copy, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
		const finished = await finishWebmRecording(await getFfmpegBinaryPath(), copy);
		await validateRecordedVideo(finished);
		const output = path.join(
			directory,
			path.basename(finished).replace("-webcam.", "-recovered-webcam."),
		);
		try {
			await linkOrCopyExclusive(finished, output);
		} catch (error) {
			// Another process may have published the same recovery while we worked.
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			if (!(await fs.lstat(output)).isFile() || (await fs.realpath(output)) !== output)
				throw error;
			await validateRecordedVideo(output);
		}
		return output;
	} finally {
		await fs.rm(scratch, { recursive: true, force: true });
	}
}

export async function readIOSWebcam(storage: IOSSessionStorage) {
	try {
		const file = await resolveIOSArtifact(storage, "webcam.json");
		if ((await fs.stat(file)).size > 1024) return;
		const {
			sessionId,
			fileName,
			timeOffsetMs,
			pending: unfinished,
		} = JSON.parse(await fs.readFile(file, "utf8"));
		if (
			sessionId !== storage.sessionId ||
			!Number.isSafeInteger(timeOffsetMs) ||
			![`ios-${sessionId}-webcam.webm`, `ios-${sessionId}-webcam.mp4`].includes(fileName)
		)
			return;
		if (unfinished !== undefined && unfinished !== true) return;
		if (unfinished && pendingIOSWebcam(storage)) return;
		// Only the exact session's own outputs are eligible. On restart prefer the
		// published MP4 if remux finished before its journal update.
		const candidates = unfinished
			? [
					`ios-${sessionId}-webcam.mp4`,
					`ios-${sessionId}-recovered-webcam.mp4`,
					`ios-${sessionId}-recovered-webcam.webm`,
					`ios-${sessionId}-webcam.webm`,
				]
			: [fileName];
		for (const name of candidates) {
			const webcamPath = path.join(storage.directory, name);
			try {
				const stat = await fs.lstat(webcamPath);
				if (!stat.isFile() || !stat.size || (await fs.realpath(webcamPath)) !== webcamPath)
					continue;
				if (unfinished && name === `ios-${sessionId}-webcam.webm`)
					return {
						webcamPath: await recoverWebcam(webcamPath),
						timeOffsetMs: timeOffsetMs as number,
					};
				if (unfinished) {
					const { validateRecordedVideo } = await import("../diagnostics");
					await validateRecordedVideo(webcamPath);
				}
				return { webcamPath, timeOffsetMs: timeOffsetMs as number };
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT")
					console.warn("Unable to validate iOS webcam", error);
			}
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT")
			console.warn("Unable to restore iOS webcam", error);
		return;
	}
}
