import { crc32 } from "node:zlib";
import {
	PROJECT_THUMBNAIL_HEIGHT,
	PROJECT_THUMBNAIL_RENDER_VERSION,
	PROJECT_THUMBNAIL_WIDTH,
} from "../../../src/lib/projectThumbnail";

import { isProjectWebpThumbnail } from "./webpThumbnail";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const marker = Buffer.from(`RecordlyThumbnail\0${PROJECT_THUMBNAIL_RENDER_VERSION}`);

const pngPrefix = "data:image/png;base64,";
const webpPrefix = "data:image/webp;base64,";

/** PNG fallback uses a marker; WebP cache filenames carry the render version. */
export function encodeComposedThumbnail(dataUrl: string): Buffer {
	if (typeof dataUrl !== "string" || dataUrl.length > 6 * 1024 * 1024)
		throw new Error("Invalid project thumbnail");
	if (dataUrl.startsWith(webpPrefix)) {
		const webp = Buffer.from(dataUrl.slice(webpPrefix.length), "base64");
		if (!isProjectWebpThumbnail(webp, webp.length))
			throw new Error("Invalid WebP project thumbnail");
		return webp;
	}
	if (!dataUrl.startsWith(pngPrefix)) throw new Error("Invalid project thumbnail");
	const png = Buffer.from(dataUrl.slice(pngPrefix.length), "base64");
	if (
		png.length < 45 ||
		!png.subarray(0, 8).equals(signature) ||
		png.toString("ascii", 12, 16) !== "IHDR" ||
		png.readUInt32BE(16) !== PROJECT_THUMBNAIL_WIDTH ||
		png.readUInt32BE(20) !== PROJECT_THUMBNAIL_HEIGHT
	)
		throw new Error("Invalid project thumbnail dimensions");
	const chunk = Buffer.alloc(marker.length + 12);
	chunk.writeUInt32BE(marker.length, 0);
	chunk.write("tEXt", 4);
	marker.copy(chunk, 8);
	chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
	return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

export function isComposedPngThumbnail(header: Buffer) {
	return (
		header.length >= 41 + marker.length &&
		header.subarray(0, 8).equals(signature) &&
		header.toString("ascii", 12, 16) === "IHDR" &&
		header.readUInt32BE(16) >= PROJECT_THUMBNAIL_WIDTH &&
		header.readUInt32BE(20) >= PROJECT_THUMBNAIL_HEIGHT &&
		header.subarray(41, 41 + marker.length).equals(marker)
	);
}
