import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openLocalFile } from "./localFile.mjs";

export function renderRegistry(root, ProjectError) {
	const hash = (s) => createHash("sha256").update(s).digest("hex");
	const base =
		process.env.RECORDLY_AGENT_DIR ||
		(process.env.RECORDLY_EDITOR_SOCKET && dirname(process.env.RECORDLY_EDITOR_SOCKET));
	const name = "renders-" + hash(root).slice(0, 24);
	// Never accept a pre-created registry under a shared Linux temporary directory.
	const folder =
		!base && process.platform === "linux"
			? join(homedir(), ".recordly-" + name)
			: join(base || tmpdir(), name);
	function checkPrivate(stat) {
		if (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
			throw new ProjectError("Export registry must be private to the current user.");
	}
	async function checkFolder() {
		const stat = await lstat(folder);
		if (!stat.isDirectory()) throw new ProjectError("Invalid export registry directory");
		checkPrivate(stat);
	}
	async function identity(path) {
		const s = await lstat(path);
		if (!s.isFile()) throw new ProjectError("Expected a regular export");
		return hash(JSON.stringify([path, s.dev, s.ino, s.size, s.mtimeMs]));
	}
	async function rememberExport(path) {
		const id = await identity(path);
		await mkdir(folder, { mode: 0o700, recursive: true });
		await checkFolder();
		const marker = join(folder, id);
		const entry = await lstat(marker).catch((error) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (entry) {
			if (!entry.isFile()) throw new ProjectError("Expected a regular file");
			checkPrivate(entry);
			// Older writers could leave a truncated marker after a failed write.
			if (entry.size >= Buffer.byteLength(path)) {
				await resolveExport(id);
				return id;
			}
		}
		// Concurrent polls for this identity publish the same path. Never expose
		// partially written data, including while repairing a truncated marker.
		const staging = join(folder, randomUUID());
		const file = await open(staging, "wx", 0o600);
		try {
			try {
				await file.writeFile(path);
			} finally {
				await file.close();
			}
			await rename(staging, marker);
		} catch (error) {
			await rm(staging, { force: true });
			throw error;
		}
		return id;
	}
	async function resolveExport(id) {
		if (!/^[a-f0-9]{64}$/.test(id)) throw new ProjectError("Invalid export ID");
		await checkFolder();
		const marker = await openLocalFile(join(folder, id));
		try {
			checkPrivate(await marker.stat());
			const path = await marker.readFile("utf8");
			if ((await identity(path)) !== id)
				throw new ProjectError("Export has changed. Export again.");
			return path;
		} finally {
			await marker.close();
		}
	}
	return { rememberExport, resolveExport };
}
