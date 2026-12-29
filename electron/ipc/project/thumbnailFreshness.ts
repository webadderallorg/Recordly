import { constants } from "node:fs";
import fs from "node:fs/promises";
import { isComposedPngThumbnail } from "./composedThumbnail";
import { matchesThumbnailOwner } from "./thumbnailOwnership";
import { isProjectWebpThumbnail } from "./webpThumbnail";

// Older releases wrote 320px previews. Hide those and previews predating edits;
// the editor replaces them with a current-size render when returning home.
export async function hasFreshProjectThumbnail(
	thumbnailPath: string,
	projectModifiedAt: number,
	revision: string | null = null,
) {
	let file: Awaited<ReturnType<typeof fs.open>> | undefined;
	try {
		file = await fs.open(
			thumbnailPath,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		const stat = await file.stat();
		if (!stat.isFile() || stat.mtimeMs < projectModifiedAt) return false;
		const header = Buffer.alloc(96);
		const { bytesRead } = await file.read(header, 0, header.length, 0);
		const bytes = header.subarray(0, bytesRead);
		if (!thumbnailPath.endsWith(".webp")) return isComposedPngThumbnail(bytes);
		// Validate the exact image we read, not a later replacement at the same path.
		return (
			isProjectWebpThumbnail(bytes, stat.size) &&
			(await matchesThumbnailOwner(
				thumbnailPath,
				revision,
				await file.stat({ bigint: true }),
			))
		);
	} catch {
		return false;
	} finally {
		await file?.close();
	}
}
