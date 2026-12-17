import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { accessLevel } from "./authorization.mjs";

const check = async (file, mode) =>
	!!file &&
	access(file, mode).then(
		() => true,
		() => false,
	);
export function registerDoctor({ tool, root, media, send }) {
	tool(
		"doctor",
		"Check Recordly runtime, permissions, editor connection and local dependencies without opening files or recording.",
		{},
		async () => {
			const [scope, projectsReadable, mediaReadable, mediaWritable, ffmpeg, bridge] =
				await Promise.all([
					accessLevel(),
					check(root, constants.R_OK),
					check(media, constants.R_OK),
					check(media, constants.W_OK),
					promisify(execFile)(process.env.RECORDLY_FFMPEG || "ffmpeg", ["-version"], {
						timeout: 5000,
						windowsHide: true,
					}).then(
						({ stdout }) => stdout.split("\n")[0].slice(0, 140),
						() => null,
					),
					send ? send({ kind: "doctor" }).catch(() => null) : null,
				]);
			return {
				platform: process.platform,
				architecture: process.arch,
				node: process.versions.node,
				scope,
				projectsReadable,
				mediaReadable,
				mediaWritable,
				ffmpeg,
				desktop: bridge ?? { connected: false },
				windowHelper:
					process.platform === "darwin" &&
					process.argv.includes("--capture") &&
					(await check(join(import.meta.dirname, "window-capture"), constants.X_OK)),
				issues: [
					!projectsReadable && "Check Projects access",
					media && !mediaReadable && "Check media access",
					media && !mediaWritable && "Check media write permissions",
					!ffmpeg && "Check FFmpeg",
					!bridge && "Open the connected Recordly app for live tools",
				].filter(Boolean),
			};
		},
	);
}
