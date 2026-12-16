type ColorInfo = {
	color_transfer?: string;
	color_space?: string;
	color_primaries?: string;
};

// FFmpeg evaluates dar after autorotation. Fit even, square-pixel dimensions
// inside 1280x720 or 720x1280, including anamorphic input.
const height = "min(ih,min(1280/max(dar,1),720/min(dar,1)))";
export const PREVIEW_SIZE = `w='max(2,2*round(${height}*dar/2))':h='max(2,2*round(${height}/2))'`;
export const STRIP_HDR =
	"sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL";

export function isHdrSource(video: ColorInfo) {
	return video.color_transfer === "smpte2084" || video.color_transfer === "arib-std-b67";
}

// Recordly ships FFmpeg 8.1 without libzimg. Its built-in scaler defaults to
// colorimetric clipping; perceptual intent compresses HDR highlights into SDR.
export function createPortableHdrFilter(video: ColorInfo): string {
	if (!isHdrSource(video)) throw new Error("Missing HDR transfer");
	const transfer = video.color_transfer === "smpte2084" ? "smpte2084" : "arib-std-b67";
	const matrix = video.color_space ? "" : ":in_color_matrix=bt2020";
	const primaries = video.color_primaries ? "" : ":in_primaries=bt2020";
	return [
		`scale=${PREVIEW_SIZE}:flags=bilinear:in_transfer=${transfer}${matrix}${primaries}` +
			":intent=perceptual:out_color_matrix=bt709:out_range=limited:out_transfer=bt709:out_primaries=bt709",
		"format=yuv420p",
		STRIP_HDR,
		"setsar=1",
	].join(",");
}
