import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { CheckpointMedia } from "./agentCheckpoints";
import {
	rememberApprovedLocalReadPath,
	resolveApprovedLocalMediaPath,
} from "./ipc/project/manager";
import { projectAudioPaths } from "./ipc/project/projectAudioPaths";
import { isSupportedLocalMediaPath } from "./mediaTypes";

function sources(snapshot: unknown) {
	const project = snapshot as {
		videoPath?: unknown;
		editor?: { webcam?: { sourcePath?: unknown } };
	};
	return [
		...new Set([
			project?.videoPath,
			project?.editor?.webcam?.sourcePath,
			...projectAudioPaths(snapshot),
		]),
	].filter((file): file is string => typeof file === "string" && path.isAbsolute(file));
}

async function identity(file: string) {
	const info = await stat(file, { bigint: true }).catch(() => null);
	if (!info?.isFile() || !isSupportedLocalMediaPath(file)) return null;
	return JSON.stringify([
		file,
		String(info.dev),
		String(info.ino),
		String(info.birthtimeNs),
		String(info.size),
		String(info.mtimeNs),
	]);
}

// These grants live only in the private checkpoint, never in exported project data.
// A path from the renderer or a replacement file is not evidence of prior approval.
export function checkpointMedia(
	approved: (file: string) => Promise<string | null>,
	remember: (file: string) => Promise<void>,
	current: () => boolean,
): CheckpointMedia {
	return {
		async capture(snapshot) {
			if (!current()) return [];
			const grants = [];
			for (const source of sources(snapshot)) {
				const file = await approved(source);
				const grant = file && (await identity(file));
				if (grant) grants.push(grant);
			}
			return current() ? grants : [];
		},
		async restore(snapshot, grants) {
			if (!Array.isArray(grants) || !grants.length) return;
			for (const source of sources(snapshot)) {
				const file = await realpath(source).catch(() => null);
				if (!file) continue;
				const grant = await identity(file);
				if (grant && grants.includes(grant) && current()) await remember(file);
			}
		},
	};
}

export function projectCheckpointMedia(current: () => boolean) {
	return checkpointMedia(
		resolveApprovedLocalMediaPath,
		(file) => rememberApprovedLocalReadPath(file, false),
		current,
	);
}
