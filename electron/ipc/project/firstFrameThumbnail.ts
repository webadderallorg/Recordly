import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
	PROJECT_THUMBNAIL_HEIGHT,
	PROJECT_THUMBNAIL_WIDTH,
	thumbnailContentSize,
} from "../../../src/lib/projectThumbnail";
import { getFfmpegBinaryPath } from "../ffmpeg/binary";

const content = thumbnailContentSize(PROJECT_THUMBNAIL_WIDTH, PROJECT_THUMBNAIL_HEIGHT);
const run = promisify(execFile);
let queue = Promise.resolve();

export function createProjectFirstFrameThumbnail(sourcePath: string): Promise<Buffer> {
	const task = queue.then(async () => {
		const result = await run(
			await getFfmpegBinaryPath(),
			[
				"-hide_banner",
				"-loglevel",
				"error",
				"-nostdin",
				"-threads",
				"1",
				"-i",
				sourcePath,
				"-frames:v",
				"1",
				"-an",
				"-vf",
				`scale=${content.width}:${content.height}:force_original_aspect_ratio=decrease,pad=${PROJECT_THUMBNAIL_WIDTH}:${PROJECT_THUMBNAIL_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=0xe9edf5`,
				"-f",
				"image2pipe",
				"-c:v",
				"png",
				"pipe:1",
			],
			{ encoding: "buffer", maxBuffer: 4 * 1024 * 1024, timeout: 15000, windowsHide: true },
		);
		if (!result.stdout.length) throw new Error("Project source has no preview frame");
		return result.stdout;
	});
	queue = task.then(
		() => undefined,
		() => undefined,
	);
	return task;
}
