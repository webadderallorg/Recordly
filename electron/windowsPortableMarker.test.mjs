import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addPortableMarkerToZip, readZipEntry } from "../scripts/windows-portable-marker.mjs";

const PORTABLE_MARKER_NAME = "recordly-portable.txt";
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const roots = [];

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace() {
	const root = await mkdtemp(path.join(tmpdir(), "recordly-marker-"));
	roots.push(root);
	return root;
}

function python(script, args) {
	const pythonCmd = process.platform === "win32" ? "python" : "python3";
	return new Promise((resolve, reject) => {
		const child = spawn(pythonCmd, ["-c", script, ...args], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) resolve();
			else reject(new Error(stderr.trim() || `${pythonCmd} exited ${code}`));
		});
	});
}

async function createZip(zipPath, entries) {
	const payload = JSON.stringify(entries);
	await python(
		`
import json, sys, zipfile
zip_path, payload = sys.argv[1:]
with zipfile.ZipFile(zip_path, "w") as archive:
    for name, content in json.loads(payload).items():
        archive.writestr(name, content)
`,
		[zipPath, payload],
	);
}

describe("Windows ZIP portable marker", () => {
	it("adds the marker beside Recordly.exe in a real ZIP and leaves the installer alone", async () => {
		const root = await workspace();
		const zip = path.join(root, "Recordly-windows-x64.zip");
		const installer = path.join(root, "Recordly-windows-x64.exe");
		await createZip(zip, {
			"Recordly.exe": "exe",
			"resources/app.asar": "app",
		});
		expect((await readFile(zip)).subarray(0, 4)).toEqual(ZIP_MAGIC);
		await writeFile(installer, "installer");
		const before = await readFile(installer);

		const entry = await addPortableMarkerToZip(zip);

		expect(entry).toBe(PORTABLE_MARKER_NAME);
		expect(await readZipEntry(zip, PORTABLE_MARKER_NAME)).toContain("unpacked Recordly ZIP");
		expect((await readFile(zip)).subarray(0, 4)).toEqual(ZIP_MAGIC);
		expect(await readFile(installer)).toEqual(before);
	});

	it("follows Recordly.exe when an older archive keeps it under win-unpacked", async () => {
		const root = await workspace();
		const zip = path.join(root, "Recordly-windows-x64.zip");
		await createZip(zip, { "win-unpacked/Recordly.exe": "exe" });

		const entry = await addPortableMarkerToZip(zip);

		expect(entry).toBe(`win-unpacked/${PORTABLE_MARKER_NAME}`);
		expect(await readZipEntry(zip, entry)).toContain("unpacked Recordly ZIP");
	});

	it("refuses a tar file that only has a .zip name", async () => {
		const root = await workspace();
		const fake = path.join(root, "not-a-zip.zip");
		await writeFile(fake, "this is not a zip");

		await expect(addPortableMarkerToZip(fake)).rejects.toThrow("not a ZIP");
	});
});
