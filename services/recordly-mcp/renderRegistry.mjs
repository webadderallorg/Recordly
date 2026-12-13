import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
export function renderRegistry(root, ProjectError) {
	const hash = (s) => createHash("sha256").update(s).digest("hex");
	const folder = join(
		process.env.RECORDLY_AGENT_DIR ||
			(process.env.RECORDLY_EDITOR_SOCKET
				? dirname(process.env.RECORDLY_EDITOR_SOCKET)
				: tmpdir()),
		"renders-" + hash(root).slice(0, 24),
	);
	async function identity(path) {
		const s = await lstat(path);
		if (!s.isFile()) throw new ProjectError("Expected a regular export");
		return hash(JSON.stringify([path, s.dev, s.ino, s.size, s.mtimeMs]));
	}
	async function rememberExport(path) {
		const id = await identity(path);
		await mkdir(folder, { mode: 0o700, recursive: true });
		try {
			await writeFile(join(folder, id), path, { mode: 0o600, flag: "wx" });
		} catch (e) {
			if (e.code !== "EEXIST") throw e;
		}
		return id;
	}
	async function resolveExport(id) {
		if (!/^[a-f0-9]{64}$/.test(id)) throw new ProjectError("Invalid export ID");
		const path = await readFile(join(folder, id), "utf8");
		if ((await identity(path)) !== id)
			throw new ProjectError("Export has changed. Export again.");
		return path;
	}
	return { rememberExport, resolveExport };
}
