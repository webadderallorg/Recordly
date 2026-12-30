import {
	persistRecordingSessionManifest,
	resolveRecordingSessionManifest,
} from "../../project/session";
import { readIOSJournal, resolveIOSArtifact, type IOSSessionStorage } from "./storage";

export type SavedIOSWebcam = { webcamPath: string; timeOffsetMs: number };

/** A stalled HUD can register its stream even after the native movie has committed. */
export async function linkCommittedIOSWebcam(storage: IOSSessionStorage, saved: SavedIOSWebcam) {
	const journal = await readIOSJournal(storage);
	if (journal.state !== "committed" || !journal.committedFile) return;
	const videoPath = await resolveIOSArtifact(storage, journal.committedFile);
	const session = await resolveRecordingSessionManifest(videoPath);
	if (session?.captureMetadata?.sourceKind !== "ios-device") return;
	if (session.webcamPath && session.webcamPath !== saved.webcamPath) return;
	await persistRecordingSessionManifest({ ...session, ...saved });
	return videoPath;
}
