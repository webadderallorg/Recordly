import {
	PROJECT_THUMBNAIL_HEIGHT,
	PROJECT_THUMBNAIL_WIDTH,
} from "../../../src/lib/projectThumbnail";

/** Check the container and dimensions without loading or decoding image pixels. */
export function isProjectWebpThumbnail(header: Buffer, fileSize: number) {
	if (
		header.length < 30 ||
		header.toString("ascii", 0, 4) !== "RIFF" ||
		header.toString("ascii", 8, 12) !== "WEBP" ||
		header.readUInt32LE(4) + 8 !== fileSize
	)
		return false;

	const chunkSize = header.readUInt32LE(16);
	if (20 + chunkSize + (chunkSize % 2) > fileSize) return false;
	let width: number;
	let height: number;
	switch (header.toString("ascii", 12, 16)) {
		case "VP8 ":
			if (chunkSize <= 10 || header.readUIntLE(23, 3) !== 0x2a019d) return false;
			width = header.readUInt16LE(26) & 0x3fff;
			height = header.readUInt16LE(28) & 0x3fff;
			break;
		case "VP8L": {
			if (chunkSize <= 5 || header[20] !== 0x2f) return false;
			const bits = header.readUInt32LE(21);
			width = (bits & 0x3fff) + 1;
			height = ((bits >>> 14) & 0x3fff) + 1;
			break;
		}
		case "VP8X":
			if (chunkSize !== 10 || fileSize <= 38 || (header[20] & 0x02) !== 0) return false;
			width = header.readUIntLE(24, 3) + 1;
			height = header.readUIntLE(27, 3) + 1;
			break;
		default:
			return false;
	}
	return width === PROJECT_THUMBNAIL_WIDTH && height === PROJECT_THUMBNAIL_HEIGHT;
}
