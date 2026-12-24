import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { access, open, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PORTABLE_MARKER_NAME = "recordly-portable.txt";
const MARKER_SOURCE = path.join(import.meta.dirname, PORTABLE_MARKER_NAME);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * Add the portable marker to a finished Windows ZIP only.
 * The NSIS installer is a separate file and is left unchanged, so an
 * installed copy does not start keeping its data beside Program Files.
 * electron-builder stores Recordly.exe at the archive root. Older ZIPs
 * stored it under win-unpacked, so the folder is detected from the archive.
 */
export async function addPortableMarkerToZip(zipPath, options = {}) {
	const source = options.markerPath ?? MARKER_SOURCE;
	const handle = await open(zipPath, "r");
	const header = Buffer.alloc(4);
	let bytesRead = 0;
	try {
		({ bytesRead } = await handle.read(header, 0, 4, 0));
	} finally {
		await handle.close();
	}
	if (bytesRead < 4 || !header.equals(ZIP_MAGIC)) {
		throw new Error(`${zipPath} is not a ZIP archive`);
	}
	await access(source);
	const marker = (await readFile(source)).toString("utf8");
	const exeName = options.executableName ?? "Recordly.exe";
	const script = `
import sys, zipfile
zip_path, exe_name, marker_name, marker = sys.argv[1:]
with zipfile.ZipFile(zip_path, "r") as archive:
    names = [name.replace("\\\\", "/") for name in archive.namelist()]
matches = [name for name in names if name.split("/")[-1].lower() == exe_name.lower()]
if len(matches) != 1:
    raise SystemExit(f"expected one {exe_name} entry, found {matches}")
folder = matches[0].rsplit("/", 1)[0] if "/" in matches[0] else ""
entry = f"{folder}/{marker_name}" if folder else marker_name
if entry in names:
    raise SystemExit(f"{entry} is already in the archive")
with zipfile.ZipFile(zip_path, "a") as archive:
    archive.writestr(entry, marker)
print(entry)
`;
	const pythonCmd = options.python ?? (process.platform === "win32" ? "python" : "python3");
	const entry = (
		await run(pythonCmd, ["-c", script, zipPath, exeName, PORTABLE_MARKER_NAME, marker])
	).trim();
	return entry;
}

function run(command, args) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) resolve(stdout);
			else reject(new Error(stderr.trim() || `${command} exited ${code}`));
		});
	});
}

export async function readZipEntry(zipPath, name) {
	const script = `
import sys, zipfile
zip_path, name = sys.argv[1:]
with zipfile.ZipFile(zip_path) as archive:
    sys.stdout.buffer.write(archive.read(name))
`;
	const pythonCmd = process.platform === "win32" ? "python" : "python3";
	return run(pythonCmd, ["-c", script, zipPath, name]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const zipPath = process.argv[2];
	if (!zipPath) {
		console.error("Usage: node scripts/windows-portable-marker.mjs <Recordly-windows-x64.zip>");
		process.exit(1);
	}
	const entry = await addPortableMarkerToZip(path.resolve(zipPath));
	console.log(entry);
}
