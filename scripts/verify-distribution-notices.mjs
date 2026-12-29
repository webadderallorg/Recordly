import { readFileSync } from "node:fs";
import path from "node:path";
import { verifyFfmpegDistribution } from "./ffmpeg-distribution.mjs";
import { assertFfmpegSourceClearance } from "./ffmpeg-source-clearance.mjs";

export function verifyPackagedDistributionNotices(resourcesDir, binaryPath) {
	const directory = path.join(resourcesDir, "licenses");
	const manifest = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
	const profile = process.env.RECORDLY_RELEASE_PROFILE || "agpl";
	if ((manifest.releaseProfile ?? "agpl") !== profile)
		throw new Error(
			`Expected ${profile} distribution notices, found ${manifest.releaseProfile}.`,
		);
	if (
		profile === "official" &&
		!readFileSync(path.join(directory, "LICENSE.md")).equals(
			readFileSync(new URL("../build/recordly-official-license.txt", import.meta.url)),
		)
	) {
		throw new Error("Packaged official terms differ from the checked-in desktop licence.");
	}
	const { platform, arch } = manifest;
	const metadata = path.join(directory, "ffmpeg", "ffmpeg");
	const sources = path.join(directory, "ffmpeg", "sources");
	const ffprobe =
		platform === "win32"
			? path.join(
					path.dirname(binaryPath),
					"../ffprobe-static/bin/win32",
					arch,
					"ffprobe.exe",
				)
			: path.join(path.dirname(binaryPath), "ffprobe-recordly");
	assertFfmpegSourceClearance({
		platform,
		arch,
		ffmpeg: binaryPath,
		ffprobe,
		metadata,
		probeMetadata: path.join(directory, "ffprobe", "ffprobe"),
		sources,
	});
	for (const file of [
		"LICENSE.md",
		"THIRD_PARTY_NOTICES.md",
		"SOURCE_CODE.txt",
		"assets/cursors/community/bee/LICENSE",
		"assets/cursors/community/breezex/LICENSE",
		"assets/cursors/community/catppuccin-pink/LICENSE",
		"assets/cursors/pixel-glove/LICENSE.GPL",
		"assets/cursors/pixel-glove/arrow.svg",
		"assets/fonts/dm-sans/OFL.txt",
		"assets/fonts/inter/OFL.txt",
		"assets/fonts/open-runde/LICENSE.txt",
		"assets/fonts/webadderall-sans/OFL.txt",
		"assets/mcp/NOTICES.txt",
		"assets/fonts/tiktok-sans/OFL.txt",
		"native/sherpa-onnx/LICENSE",
		"native/onnxruntime/LICENSE",
		"native/onnxruntime/ThirdPartyNotices.txt",
	]) {
		if (!readFileSync(path.join(directory, file), "utf8").trim()) {
			throw new Error(`Packaged distribution notice is empty: ${file}`);
		}
	}
	for (const pkg of manifest.packages) {
		for (const file of pkg.legalFiles) {
			readFileSync(path.join(directory, pkg.noticeDirectory, file));
		}
	}
	if (platform === "darwin")
		verifyFfmpegDistribution(binaryPath, {
			platform,
			arch,
			metadataPath: metadata,
			sourcesPath: sources,
			macProbePath: path.join(resourcesDir, "ffprobe"),
		});
	return manifest;
}
