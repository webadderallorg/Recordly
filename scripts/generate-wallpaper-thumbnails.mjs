// Vite runs this before serving or copying public/. Commit both the WebPs and the URL map.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ffmpeg from "ffmpeg-static";
import { BUILT_IN_WALLPAPERS, isVideoWallpaperSource } from "../src/lib/wallpapers.ts";

const manifest = new URL("../src/assets/wallpaper-thumbnails.json", import.meta.url);
const existing = existsSync(manifest) ? readFileSync(manifest, "utf8") : "{}";
const previous = JSON.parse(existing);
const previews = {};
const directory = new URL("../public/wallpaper-thumbnails/", import.meta.url);
mkdirSync(directory, { recursive: true });

// Match the gallery's object-cover crop at 2x; never modify the full-resolution original.
const recipe = [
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
];

function encode(input) {
	// ffmpeg-static respects FFMPEG_BIN; not all of its platform builds provide libwebp.
	for (const binary of [ffmpeg, "ffmpeg"]) {
		if (!binary) continue;
		const result = spawnSync(binary, ["-v", "error", "-threads", "1", "-i", input, ...recipe], {
			windowsHide: true,
		});
		if (result.status === 0 && result.stdout.length) return result.stdout;
	}
	throw new Error(`Could not thumbnail ${input}. Set FFMPEG_BIN to FFmpeg with libwebp support.`);
}

function publish(url, data) {
	const temp = new URL(`${url.href}.${process.pid}.tmp`);
	writeFileSync(temp, data);
	renameSync(temp, url);
}

for (const { id, publicPath, relativePath } of BUILT_IN_WALLPAPERS) {
	if (isVideoWallpaperSource(publicPath)) continue;
	const input = fileURLToPath(new URL(`../public/${relativePath}`, import.meta.url));
	const output = new URL(`${id}.webp`, directory);
	// Checkout timestamps are unreliable. Include the output to detect damaged files, too.
	const source = createHash("sha256").update(JSON.stringify(recipe)).update(readFileSync(input));
	const url = (image) =>
		`/wallpaper-thumbnails/${id}.webp?v=${source.copy().update(image).digest("hex").slice(0, 16)}`;
	let image = existsSync(output) ? readFileSync(output) : null;
	if (!image || url(image) !== previous[publicPath]) {
		image = encode(input);
		publish(output, image);
	}
	previews[publicPath] = url(image);
}
const next = `${JSON.stringify(previews, null, "\t")}\n`;
if (next !== existing) publish(manifest, next);
