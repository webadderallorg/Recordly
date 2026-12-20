import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	createPortableHdrFilter,
	portableHdrCpuArgs,
} from "../electron/ipc/preview-proxy/portableHdrFilter.ts";

function invoke(ffmpegPath, args, options = {}) {
	return execFileSync(
		ffmpegPath,
		["-hide_banner", "-loglevel", "error", "-nostdin", "-filter_threads", "1", ...args],
		{ timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, ...options },
	);
}

/** Run the same portable filter used by the desktop proxy against a real bundled binary. */
export function verifyFfmpegPreviewProxy(ffmpegPath, { platform, arch } = {}) {
	const workspace = mkdtempSync(path.join(os.tmpdir(), "recordly-preview-smoke-"));
	try {
		for (const transfer of ["smpte2084", "arib-std-b67"]) {
			const source = path.join(workspace, `${transfer}.mkv`);
			const proxy = path.join(workspace, `${transfer}.mp4`);
			const color = [
				"-color_range",
				"tv",
				"-colorspace",
				"bt2020nc",
				"-color_primaries",
				"bt2020",
				"-color_trc",
				transfer,
			];
			// Only frame 4 (0.5s at 8 fps) has a white corner. Keep the middle row
			// as an unmodified luminance ramp for the tone-mapping assertions.
			const luma = "if(lt(X,48)*lt(Y,32),64+876*eq(N,4),64+876*X/(W-1))";
			invoke(ffmpegPath, [
				"-f",
				"lavfi",
				"-i",
				"nullsrc=s=320x180:r=8:d=1",
				"-vf",
				`format=yuv420p10le,geq=lum='${luma}':cb=512:cr=512,setparams=range=tv:colorspace=bt2020nc:color_primaries=bt2020:color_trc=${transfer}`,
				"-threads",
				"1",
				"-c:v",
				"ffv1",
				...color,
				source,
			]);
			const filter = createPortableHdrFilter({ color_transfer: transfer });
			invoke(ffmpegPath, [
				...portableHdrCpuArgs(platform, arch),
				"-i",
				source,
				"-vf",
				filter,
				"-c:v",
				"libx264",
				"-threads",
				"1",
				"-preset",
				"ultrafast",
				"-g",
				"4",
				"-color_primaries",
				"bt709",
				"-color_trc",
				"bt709",
				"-colorspace",
				"bt709",
				"-movflags",
				"+frag_keyframe+empty_moov+default_base_moof",
				proxy,
			]);
			const tags = spawnSync(
				ffmpegPath,
				[
					"-hide_banner",
					"-nostdin",
					"-ss",
					"0.5",
					"-i",
					proxy,
					"-filter_threads",
					"1",
					"-vf",
					"showinfo",
					"-frames:v",
					"1",
					"-f",
					"null",
					"-",
				],
				{ encoding: "utf8", timeout: 20_000, windowsHide: true },
			);
			if (
				tags.status !== 0 ||
				!/color_space:bt709 color_primaries:bt709 color_trc:bt709/.test(tags.stderr ?? "")
			)
				throw new Error(`Packaged FFmpeg returned incorrect SDR colors for ${transfer}.`);

			const seekFrame = (file, time = "0.50") =>
				invoke(ffmpegPath, [
					"-ss",
					time,
					"-i",
					file,
					"-frames:v",
					"1",
					"-threads",
					"1",
					"-pix_fmt",
					"gray",
					"-f",
					"rawvideo",
					"pipe:1",
				]);
			const originalFrame = seekFrame(source);
			const proxyFrame = seekFrame(proxy);
			const marker = 16 * 320 + 24;
			const sample = (frame, x) => frame[90 * 320 + x];
			if (
				proxyFrame.length !== 320 * 180 ||
				!(seekFrame(proxy, "0")[marker] < 48 && proxyFrame[marker] > 200) ||
				!(
					sample(proxyFrame, 32) < sample(proxyFrame, 160) &&
					sample(proxyFrame, 160) < sample(proxyFrame, 288)
				) ||
				![64, 128, 192, 256].some(
					(x) => Math.abs(sample(proxyFrame, x) - sample(originalFrame, x)) > 8,
				)
			) {
				throw new Error(`Packaged FFmpeg could not seek a tone-mapped ${transfer} proxy.`);
			}
		}
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
}
