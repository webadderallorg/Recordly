import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { normalizeCaptureMetadata } from "../../../src/shared/iosCapture";
import { RECORDING_SESSION_MANIFEST_SUFFIX } from "../constants";
import { IOS_SESSION_UUID, resolveIOSArtifact } from "../recording/ios/storage";
import { readIOSWebcam } from "../recording/ios/webcam";
import type { RecordingSessionData, RecordingSessionManifest } from "../types";
import { normalizeVideoSourcePath, parseJsonWithByteOrderMark } from "../utils";

function normalizeRecordingTimeOffsetMs(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
}

function normalizeCaptureSourceKind(value: unknown): RecordingSessionData["captureSourceKind"] {
	return value === "screen" || value === "window" ? value : undefined;
}

export function getRecordingSessionManifestPath(videoPath: string) {
	const extension = path.extname(videoPath);
	const baseName = path.basename(videoPath, extension);
	return path.join(path.dirname(videoPath), `${baseName}${RECORDING_SESSION_MANIFEST_SUFFIX}`);
}

// Keep writes and removals in order even if filesystem operations overlap.
const manifestWrites = new Map<string, Promise<void>>();
export async function persistRecordingSessionManifest(session: RecordingSessionData) {
	const video = normalizeVideoSourcePath(session.videoPath);
	if (!video) return;
	return queueManifestWrite(video, () => writeRecordingSessionManifest(session));
}

async function queueManifestWrite(video: string, write: () => Promise<void>) {
	const key = getRecordingSessionManifestPath(video);
	const prior = manifestWrites.get(key) ?? Promise.resolve();
	const next = prior.catch(() => undefined).then(write);
	manifestWrites.set(key, next);
	try {
		await next;
	} finally {
		if (manifestWrites.get(key) === next) manifestWrites.delete(key);
	}
}
// Serialize the read and the write so a late camera cannot undo a user edit.
export async function attachIOSWebcam(
	videoPath: string,
	saved: { webcamPath: string; timeOffsetMs: number },
) {
	let attached = false;
	await queueManifestWrite(videoPath, async () => {
		const session = await resolveRecordingSessionManifest(videoPath);
		if (session?.captureMetadata?.sourceKind !== "ios-device" || session.webcamRemoved) return;
		if (session.webcamPath && session.webcamPath !== saved.webcamPath) return;
		await writeRecordingSessionManifest({ ...session, ...saved });
		attached = true;
	});
	return attached;
}

async function writeRecordingSessionManifest(session: RecordingSessionData): Promise<void> {
	const normalizedVideoPath = normalizeVideoSourcePath(session.videoPath);
	if (!normalizedVideoPath) {
		return;
	}

	const normalizedWebcamPath = normalizeVideoSourcePath(session.webcamPath ?? null);
	const captureSourceKind = normalizeCaptureSourceKind(session.captureSourceKind);
	const manifestPath = getRecordingSessionManifestPath(normalizedVideoPath);

	const captureMetadata = normalizeCaptureMetadata(session.captureMetadata);
	if (
		!normalizedWebcamPath &&
		!captureSourceKind &&
		!captureMetadata &&
		!session.hideOverlayCursorByDefault
	) {
		await fs.rm(manifestPath, { force: true });
		return;
	}

	const webcamFileName =
		normalizedWebcamPath &&
		path.resolve(path.dirname(normalizedWebcamPath)) ===
			path.resolve(path.dirname(normalizedVideoPath))
			? path.basename(normalizedWebcamPath)
			: null;
	// A native commit omits the path until its camera finishes. An explicit clear
	// or replacement outside the take folder must suppress the original camera.
	const webcamRemoved =
		captureMetadata &&
		!webcamFileName &&
		(session.webcamRemoved || session.webcamPath !== undefined);
	const manifest: RecordingSessionManifest = {
		version: captureMetadata || session.hideOverlayCursorByDefault ? 3 : 2,
		...(captureMetadata ? { captureMetadata } : {}),
		hideOverlayCursorByDefault: session.hideOverlayCursorByDefault,
		videoFileName: path.basename(normalizedVideoPath),
		webcamFileName,
		...(webcamRemoved ? { webcamRemoved: true } : {}),
		timeOffsetMs: normalizeRecordingTimeOffsetMs(session.timeOffsetMs),
		...(captureSourceKind ? { captureSourceKind } : {}),
	};

	const temporaryPath = `${manifestPath}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporaryPath, JSON.stringify(manifest, null, 2), {
			encoding: "utf-8",
			flag: "wx",
			mode: 0o600,
			flush: Boolean(captureMetadata),
		});
		await fs.rename(temporaryPath, manifestPath);
		// The iOS journal can commit only after both the file and its new name are durable.
		if (captureMetadata && process.platform !== "win32") {
			const directory = await fs.open(path.dirname(manifestPath), "r");
			try {
				await directory.sync();
			} finally {
				await directory.close();
			}
		}
	} finally {
		await fs.rm(temporaryPath, { force: true });
	}
}

// Quit can finish after the device manifest is committed but before the webcam is attached.
async function restoreIOSWebcam(videoPath: string) {
	const name = path.basename(videoPath);
	if (name !== "source-video.mov" && name !== "recording.mov") return;
	const directory = path.dirname(videoPath);
	const folder = path.basename(directory);
	const sessionId = folder.slice(4);
	if (!folder.startsWith("ios-") || !IOS_SESSION_UUID.test(sessionId)) return;
	const storage = {
		directory,
		sessionId,
		journalPath: path.join(directory, "capture-journal.json"),
	};
	if ((await resolveIOSArtifact(storage, name).catch(() => null)) !== videoPath) return;
	return readIOSWebcam(storage);
}

export async function resolveRecordingSessionManifest(
	videoPath?: string | null,
): Promise<RecordingSessionData | null> {
	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const manifestPath = getRecordingSessionManifestPath(normalizedVideoPath);

	try {
		const manifestStat = await fs.lstat(manifestPath);
		if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) return null;
		const content = await fs.readFile(manifestPath, "utf-8");
		const parsed = parseJsonWithByteOrderMark<Partial<RecordingSessionManifest>>(content);
		if (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) {
			return null;
		}

		// Older webcam manifests can identify the video by the sidecar name alone.
		if (
			(parsed.version === 3 || parsed.videoFileName !== undefined) &&
			parsed.videoFileName !== path.basename(normalizedVideoPath)
		)
			return null;
		const provenance = {
			captureMetadata: normalizeCaptureMetadata(parsed.captureMetadata),
			hideOverlayCursorByDefault: parsed.hideOverlayCursorByDefault === true,
		};
		const webcamFileName =
			typeof parsed.webcamFileName === "string" && parsed.webcamFileName.trim()
				? parsed.webcamFileName.trim()
				: null;
		const captureSourceKind = normalizeCaptureSourceKind(parsed.captureSourceKind);
		const kind = captureSourceKind ? { captureSourceKind } : {};
		if (!webcamFileName) {
			const restored =
				parsed.version === 3 &&
				!parsed.webcamRemoved &&
				provenance.captureMetadata?.sourceKind === "ios-device"
					? await restoreIOSWebcam(normalizedVideoPath)
					: undefined;
			return {
				videoPath: normalizedVideoPath,
				...provenance,
				...(parsed.webcamRemoved === true ? { webcamRemoved: true } : {}),
				webcamPath: restored?.webcamPath ?? null,
				timeOffsetMs:
					restored?.timeOffsetMs ?? normalizeRecordingTimeOffsetMs(parsed.timeOffsetMs),
				...kind,
			};
		}

		const webcamPath = await resolveSessionLinkedFile(normalizedVideoPath, webcamFileName);

		return {
			videoPath: normalizedVideoPath,
			webcamPath,
			...provenance,
			timeOffsetMs: normalizeRecordingTimeOffsetMs(parsed.timeOffsetMs),
			...kind,
		};
	} catch {
		return null;
	}
}

export async function resolveLinkedWebcamPath(videoPath?: string | null): Promise<string | null> {
	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const extension = path.extname(normalizedVideoPath);
	const baseName = path.basename(normalizedVideoPath, extension);
	if (!baseName || baseName.endsWith("-webcam")) {
		return null;
	}

	const candidateExtensions = Array.from(
		new Set([extension, ".webm", ".mp4", ".mov", ".mkv", ".avi"].filter(Boolean)),
	);

	for (const candidateExtension of candidateExtensions) {
		const linked = await resolveSessionLinkedFile(
			normalizedVideoPath,
			`${baseName}-webcam${candidateExtension}`,
		);
		if (linked) return linked;
	}

	return null;
}

export async function resolveRecordingSession(
	videoPath?: string | null,
): Promise<RecordingSessionData | null> {
	const manifestSession = await resolveRecordingSessionManifest(videoPath);
	if (manifestSession) {
		return manifestSession;
	}

	const normalizedVideoPath = normalizeVideoSourcePath(videoPath);
	if (!normalizedVideoPath) {
		return null;
	}

	const linkedWebcamPath = await resolveLinkedWebcamPath(normalizedVideoPath);
	return {
		videoPath: normalizedVideoPath,
		webcamPath: linkedWebcamPath,
	};
}

async function resolveSessionLinkedFile(videoPath: string, name: string): Promise<string | null> {
	if (
		!name ||
		name !== path.basename(name) ||
		name.includes("\\") ||
		name === "." ||
		name === ".."
	)
		return null;
	try {
		const directory = await fs.realpath(path.dirname(videoPath));
		const linked = path.join(directory, name);
		const stat = await fs.lstat(linked);
		return stat.isFile() && !stat.isSymbolicLink() && (await fs.realpath(linked)) === linked
			? linked
			: null;
	} catch {
		return null;
	}
}
