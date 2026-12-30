import fs from "node:fs/promises";
import path from "node:path";
import { resolveIOSArtifact, type IOSSessionStorage } from "./storage";

interface PendingWebcam {
	storage: IOSSessionStorage;
	timeOffsetMs: number;
	saved: Promise<void>;
	release: () => void;
}

// The stream can outlive its renderer, the native helper, or both.
const pending = new Map<string, PendingWebcam>();

export function beginIOSWebcam(storage: IOSSessionStorage, timeOffsetMs: unknown) {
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
	pending.set(source, { storage, timeOffsetMs: Math.round(timeOffsetMs), saved, release });
	return source;
}

export async function settleIOSWebcam(source: string, output?: string) {
	const claim = pending.get(source);
	if (!claim) return;
	const { storage, timeOffsetMs } = claim;
	try {
		if (!output) return;
		if (output !== source && output !== source.replace(/\.webm$/, ".mp4"))
			throw new Error("INVALID_ARTIFACT_NAME");
		// Independent of the native journal so a damaged journal can be repaired
		// without losing the renderer's clock offset.
		const file = await resolveIOSArtifact(storage, "webcam.json", true);
		await fs.writeFile(
			file,
			JSON.stringify({
				sessionId: storage.sessionId,
				fileName: path.basename(output),
				timeOffsetMs,
			}),
			{ flag: "wx", mode: 0o600, flush: true },
		);
	} finally {
		pending.delete(source);
		claim.release();
	}
}

export function pendingIOSWebcam(storage: IOSSessionStorage) {
	return pending.get(path.join(storage.directory, `ios-${storage.sessionId}-webcam.webm`))?.saved;
}

// A late manifest write can outlive the close IPC. Keep it in the same quit barrier.
const lateWrites = new Set<Promise<void>>();
export function trackIOSWebcamWrite(write: Promise<void>) {
	lateWrites.add(write);
	void write
		.finally(() => lateWrites.delete(write))
		.catch((error) => {
			console.warn("Unable to attach late iOS webcam", error);
		});
}

export function hasPendingIOSWebcams() {
	return pending.size > 0 || lateWrites.size > 0;
}

export async function waitForIOSWebcams(
	saves: Promise<void>[] = [
		...lateWrites,
		...Array.from(pending.values(), (claim) => claim.saved),
	],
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

export async function readIOSWebcam(storage: IOSSessionStorage) {
	try {
		const file = await resolveIOSArtifact(storage, "webcam.json");
		if ((await fs.stat(file)).size > 1024) return;
		const { sessionId, fileName, timeOffsetMs } = JSON.parse(await fs.readFile(file, "utf8"));
		if (
			sessionId !== storage.sessionId ||
			!Number.isSafeInteger(timeOffsetMs) ||
			![`ios-${sessionId}-webcam.webm`, `ios-${sessionId}-webcam.mp4`].includes(fileName)
		)
			return;
		const webcamPath = path.join(storage.directory, fileName);
		const stat = await fs.lstat(webcamPath);
		if (!stat.isFile() || !stat.size || (await fs.realpath(webcamPath)) !== webcamPath) return;
		return { webcamPath, timeOffsetMs: timeOffsetMs as number };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT")
			console.warn("Unable to restore iOS webcam", error);
		return;
	}
}
