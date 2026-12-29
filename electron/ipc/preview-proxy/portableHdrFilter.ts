import {
	DEFAULT_PREVIEW_PROXY_PROFILE,
	PREVIEW_PROXY_PROFILES,
	type PreviewProxyProfile,
} from "../../../src/lib/preview-proxy/profile.ts";

type ColorInfo = {
	color_transfer?: string;
	color_space?: string;
	color_primaries?: string;
};

// FFmpeg evaluates dar after autorotation, including for anamorphic input.
export function previewSize(profile: PreviewProxyProfile = DEFAULT_PREVIEW_PROXY_PROFILE) {
	const { longEdge, shortEdge } = PREVIEW_PROXY_PROFILES[profile];
	const height = `min(ih,min(${longEdge}/max(dar,1),${shortEdge}/min(dar,1)))`;
	return `w='max(2,2*round(${height}*dar/2))':h='max(2,2*round(${height}/2))'`;
}

export const STRIP_HDR =
	"sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA,sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL";

export function isHdrSource(video: ColorInfo) {
	return video.color_transfer === "smpte2084" || video.color_transfer === "arib-std-b67";
}

export function portableHdrCpuArgs(platform = process.platform, arch = process.arch) {
	// FFmpeg 8.1's optimized scaler lifts blacks and compresses highlights on Intel Macs.
	// Use its scalar path only for portable HDR tone mapping on that target.
	return platform === "darwin" && arch === "x64" ? ["-cpuflags", "0"] : [];
}

// Recordly ships FFmpeg 8.1 without libzimg. Its built-in scaler defaults to
// colorimetric clipping; perceptual intent compresses HDR highlights into SDR.
export function createPortableHdrFilter(video: ColorInfo, profile?: PreviewProxyProfile): string {
	if (!isHdrSource(video)) throw new Error("Missing HDR transfer");
	const transfer = video.color_transfer === "smpte2084" ? "smpte2084" : "arib-std-b67";
	const matrix = video.color_space ? "" : ":in_color_matrix=bt2020";
	const primaries = video.color_primaries ? "" : ":in_primaries=bt2020";
	return [
		`scale=${previewSize(profile)}:flags=bilinear:in_transfer=${transfer}${matrix}${primaries}` +
			":intent=perceptual:out_color_matrix=bt709:out_range=limited:out_transfer=bt709:out_primaries=bt709",
		"format=yuv420p",
		STRIP_HDR,
		"setsar=1",
	].join(",");
}
