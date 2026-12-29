import fs from "node:fs/promises";
import path from "node:path";
import { COMPANION_AUDIO_LAYOUTS } from "../constants";

export function isCompanionAudioPath(source: string, file: string) {
	const base = source.replace(/\.[^.]+$/u, "");
	return COMPANION_AUDIO_LAYOUTS.some(
		({ systemSuffix, micSuffix }) => file === base + systemSuffix || file === base + micSuffix,
	);
}

// A selected recording includes its normal sibling audio, never implicit access
// to a symlink target. The source must already be approved and canonical.
export async function resolveRegularAudioSidecar(source: string, file: string) {
	if (!isCompanionAudioPath(source, file)) return null;
	const canonical = await fs.realpath(file).catch(() => null);
	if (canonical !== path.resolve(file)) return null;
	const stat = await fs.lstat(file).catch(() => null);
	return stat?.isFile() ? canonical : null;
}
