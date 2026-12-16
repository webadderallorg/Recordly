import fs from "node:fs/promises";
import { isComposedPngThumbnail } from "./composedThumbnail";
import { isProjectWebpThumbnail } from "./webpThumbnail";

// Older releases wrote 320px previews. Hide those and previews predating edits;
// the editor replaces them with a current-size render when returning home.
export async function hasFreshProjectThumbnail(thumbnailPath: string, projectModifiedAt: number) {
	let file: Awaited<ReturnType<typeof fs.open>> | undefined;
	try {
		file = await fs.open(thumbnailPath, "r");
		const stat = await file.stat();
		if (stat.mtimeMs < projectModifiedAt) return false;
		const header = Buffer.alloc(96);
		const { bytesRead } = await file.read(header, 0, header.length, 0);
		const bytes = header.subarray(0, bytesRead);
		return thumbnailPath.endsWith(".webp")
			? isProjectWebpThumbnail(bytes, stat.size)
			: isComposedPngThumbnail(bytes);
	} catch {
		return false;
	} finally {
		await file?.close();
	}
}
