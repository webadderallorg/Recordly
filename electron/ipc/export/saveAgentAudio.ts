import { execFile } from "node:child_process";
import { copyFile, link, lstat, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";
import { isOwnedExportPath } from "./exportStream";

const run = promisify(execFile);

// finalize-exported-video has already checked membership and the temp root.
// Keep the streamed PCM local and publish only a complete file, without
// replacing an existing file even if a destination was created concurrently.
export async function saveAgentAudio(wav: string, destination: string, reservation?: () => void) {
	const downloads = path.resolve(app.getPath("downloads"));
	if (
		!isOwnedExportPath(wav, reservation) ||
		path.extname(wav) !== ".wav" ||
		!(await lstat(wav)).isFile() ||
		path.dirname(destination) !== downloads ||
		!/^Recordly-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.(wav|m4a)$/.test(
			path.basename(destination),
		)
	) {
		throw new Error("Invalid audio export paths");
	}
	const folder = await mkdtemp(path.join(downloads, ".recordly-audio-"));
	const file = path.join(folder, "mix" + path.extname(destination));
	try {
		if (destination.endsWith(".m4a")) {
			await run(
				await getFfmpegBinaryPath(),
				[
					"-nostdin",
					"-v",
					"error",
					"-n",
					"-protocol_whitelist",
					"file",
					"-f",
					"wav",
					"-i",
					wav,
					"-map",
					"0:a:0",
					"-vn",
					"-map_metadata",
					"-1",
					"-c:a",
					"aac",
					"-b:a",
					"192k",
					file,
				],
				{ timeout: 300000, windowsHide: true },
			);
		} else {
			await copyFile(wav, file);
		}
		await link(file, destination);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}
