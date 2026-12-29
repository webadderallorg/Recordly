import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import ffmpeg from "ffmpeg-static";
import { expect, it, vi } from "vitest";
import {
	registerOwnedExportPath,
	releaseOwnedExportPath,
	reserveExportForSave,
} from "./exportStream";
import { saveAgentAudio } from "./saveAgentAudio";

vi.mock("electron", () => ({ app: { getPath: vi.fn() } }));
vi.mock("../ffmpeg/binary", () => ({ getFfmpegBinaryPath: () => ffmpeg || "ffmpeg" }));

it("saves managed PCM as WAV and playable AAC, and rejects collisions and invalid paths", async () => {
	const downloads = await fs.mkdtemp(path.join(os.tmpdir(), "recordly-agent-audio-"));
	vi.mocked(app.getPath).mockReturnValue(downloads);
	const source = path.join(downloads, "render.wav");
	const wav = path.join(downloads, "Recordly-" + randomUUID() + ".wav");
	const m4a = path.join(downloads, "Recordly-" + randomUUID() + ".m4a");
	const run = (args: string[]) =>
		execFileSync(ffmpeg || "ffmpeg", ["-nostdin", "-v", "error", ...args]);
	try {
		run(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.2", source]);
		await expect(saveAgentAudio(source, wav)).rejects.toThrow(/Invalid/);
		registerOwnedExportPath(source);
		await expect(
			saveAgentAudio(source, path.join(downloads, "..", path.basename(wav))),
		).rejects.toThrow(/Invalid/);
		const finish = reserveExportForSave(source)!;
		await expect(saveAgentAudio(source, wav)).rejects.toThrow(/Invalid/);
		await saveAgentAudio(source, wav, finish);
		expect(await fs.readFile(wav)).toEqual(await fs.readFile(source));
		await saveAgentAudio(source, m4a, finish);
		finish();
		expect(run(["-f", "mov", "-i", m4a, "-f", "s16le", "-"]).length).toBeGreaterThan(0);
		await fs.writeFile(wav, "existing");
		await expect(saveAgentAudio(source, wav)).rejects.toMatchObject({ code: "EEXIST" });
		expect(await fs.readFile(wav, "utf8")).toBe("existing");
		expect(await fs.readdir(downloads)).toHaveLength(3);
	} finally {
		releaseOwnedExportPath(source);
		await fs.rm(downloads, { recursive: true, force: true });
	}
});
