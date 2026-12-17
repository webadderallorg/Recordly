// Run with Node 22.18+ after updating the curated stills: node scripts/generate-wallpaper-thumbnails.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ffmpeg from "ffmpeg-static";
import { BUILT_IN_WALLPAPERS, isVideoWallpaperSource } from "../src/lib/wallpapers.ts";

const previews = {};
for (const { publicPath, relativePath } of BUILT_IN_WALLPAPERS) {
	if (isVideoWallpaperSource(publicPath)) continue;
	const input = fileURLToPath(new URL(`../public/${relativePath}`, import.meta.url));
	// Match the gallery's object-cover crop at 2x; never modify the full-resolution original.
	const image = execFileSync(ffmpeg, [
		"-v",
		"error",
		"-threads",
		"1",
		"-i",
		input,
		"-vf",
		"scale=96:72:force_original_aspect_ratio=increase:flags=lanczos,crop=96:72",
		"-frames:v",
		"1",
		"-c:v",
		"libwebp",
		"-quality",
		"74",
		"-f",
		"webp",
		"pipe:1",
	]);
	previews[publicPath] = `data:image/webp;base64,${image.toString("base64")}`;
}
writeFileSync(
	new URL("../src/assets/wallpaper-thumbnails.json", import.meta.url),
	`${JSON.stringify(previews, null, "\t")}\n`,
);
